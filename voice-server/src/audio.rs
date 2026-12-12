use anyhow::{bail, Context, Result};
use rubato::{audioadapter_buffers::direct::InterleavedSlice, Fft, FixedSync, Resampler};
use std::io::Cursor;
use symphonia::core::{
    audio::SampleBuffer,
    codecs::{CodecRegistry, DecoderOptions, CODEC_TYPE_NULL},
    errors::Error,
    formats::FormatOptions,
    io::MediaSourceStream,
    meta::MetadataOptions,
    probe::Hint,
};
use symphonia_adapter_libopus::OpusDecoder;

pub const RATE: usize = 16_000;
const MAX_SECONDS: usize = 600;
const RESAMPLE_FRAMES: usize = 1024;
const MAX_FLUSH_STEPS: usize = 8;

pub fn decode(bytes: Vec<u8>) -> Result<Vec<f32>> {
    let source = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
    let mut format = symphonia::default::get_probe()
        .format(
            &Hint::new(),
            source,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .context("unsupported audio container")?
        .format;
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .context("audio track missing")?;
    let id = track.id;
    let mut codecs = CodecRegistry::new();
    symphonia::default::register_enabled_codecs(&mut codecs);
    codecs.register_all::<OpusDecoder>();
    let mut decoder = codecs.make(&track.codec_params, &DecoderOptions::default())?;
    let mut mono = Vec::new();
    let mut rate = None;
    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(Error::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(error) => return Err(error.into()),
        };
        if packet.track_id() != id {
            continue;
        }
        let decoded = decoder.decode(&packet)?;
        let spec = *decoded.spec();
        if !(8_000..=192_000).contains(&spec.rate) || spec.channels.count() > 8 {
            bail!("unsupported sample rate or channels")
        }
        if rate.is_some_and(|r| r != spec.rate) {
            bail!("audio sample rate changes")
        }
        rate = Some(spec.rate);
        let mut samples = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        samples.copy_interleaved_ref(decoded);
        let channels = spec.channels.count().max(1);
        for frame in samples.samples().chunks(channels) {
            mono.push(frame.iter().sum::<f32>() / channels as f32);
        }
        if mono.len() > spec.rate as usize * MAX_SECONDS {
            bail!("recordings may be up to ten minutes")
        }
    }
    if mono.is_empty() {
        bail!("audio is empty")
    }
    resample(mono, rate.context("sample rate missing")? as usize)
}

fn resample(input: Vec<f32>, rate: usize) -> Result<Vec<f32>> {
    if rate == RATE {
        return Ok(input);
    }
    let expected = (input.len() as f64 * RATE as f64 / rate as f64).ceil() as usize;
    let mut resampler = Fft::<f32>::new(rate, RATE, RESAMPLE_FRAMES, 1, FixedSync::Input)?;
    let delay = resampler.output_delay();
    let mut output = Vec::with_capacity(expected + delay);
    let mut scratch = vec![0.; resampler.output_frames_max()];
    let mut at = 0;
    let steps = input.len().div_ceil(resampler.input_frames_next()) + MAX_FLUSH_STEPS;
    let mut block = vec![0.; resampler.input_frames_max()];
    for _ in 0..steps {
        if at >= input.len() && output.len() >= expected + delay {
            break;
        }
        let frames = resampler.input_frames_next();
        let count = frames.min(input.len().saturating_sub(at));
        block.fill(0.);
        block[..count].copy_from_slice(&input[at..at + count]);
        let adapter = InterleavedSlice::new(&block[..], 1, block.len())?;
        let scratch_len = scratch.len();
        let mut out = InterleavedSlice::new_mut(&mut scratch[..], 1, scratch_len)?;
        let (_, produced) = resampler.process_into_buffer(&adapter, &mut out, None)?;
        at += count;
        output.extend_from_slice(&scratch[..produced]);
    }
    if output.len() < expected + delay {
        bail!("resampling did not finish")
    }
    Ok(output[delay..delay + expected].to_vec())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resampling_preserves_duration_and_rejects_empty_audio() {
        let samples = resample(vec![0.25; 48_000], 48_000).unwrap();
        assert_eq!(samples.len(), 16_000);
        assert!((samples[8_000] - 0.25).abs() < 0.01);
        assert!(decode(vec![]).is_err());
    }
}
