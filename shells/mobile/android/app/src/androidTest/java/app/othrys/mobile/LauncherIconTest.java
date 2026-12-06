package app.othrys.mobile;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Path;
import android.graphics.RectF;
import android.graphics.drawable.AdaptiveIconDrawable;
import android.graphics.drawable.Drawable;
import android.os.Build;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.filters.SdkSuppress;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;
import java.io.File;
import java.io.FileOutputStream;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

@RunWith(AndroidJUnit4.class)
public class LauncherIconTest {
    private static final int LAYER_SIZE = 432;
    private static final double SAFE_RADIUS = LAYER_SIZE * 33.0 / 108;
    private static final int MIN_VISIBLE_PIXELS = 1000;
    private static final int ICON_SIZE = 216;
    private static final int ICON_CENTER = ICON_SIZE / 2;

    @Test
    @SdkSuppress(minSdkVersion = 26)
    public void masksKeepABlackRingAndTheMarkInsideTheSafeZone() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        PackageManager packages = context.getPackageManager();
        Intent launch = new Intent(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .setPackage(context.getPackageName());
        ResolveInfo launcher = packages.resolveActivity(launch, 0);
        assertNotNull("The app must have a launcher activity", launcher);
        Drawable installed = launcher.loadIcon(packages);
        assertTrue("Launcher must use an adaptive icon", installed instanceof AdaptiveIconDrawable);
        AdaptiveIconDrawable icon = (AdaptiveIconDrawable) installed;
        Bitmap foreground = renderLayer(icon.getForeground());
        Bitmap background = renderLayer(icon.getBackground());
        Bitmap monochrome = null;
        if (Build.VERSION.SDK_INT >= 33) {
            Drawable themedMark = icon.getMonochrome();
            assertNotNull("Themed icons need a monochrome layer", themedMark);
            monochrome = renderLayer(themedMark);
        }
        int visiblePixels = 0;
        for (int y = 0; y < LAYER_SIZE; y++) {
            for (int x = 0; x < LAYER_SIZE; x++) {
                int pixel = foreground.getPixel(x, y);
                int alpha = Color.alpha(pixel);
                assertEquals("The background must be opaque black", Color.BLACK, background.getPixel(x, y));
                if (monochrome != null) {
                    assertEquals("The themed icon must use the same silhouette", alpha,
                            Color.alpha(monochrome.getPixel(x, y)));
                }
                if (alpha == 0) continue;
                double radius = Math.hypot(x + 0.5 - LAYER_SIZE / 2.0, y + 0.5 - LAYER_SIZE / 2.0);
                assertTrue("The mark must remain inside the 66dp safe circle", radius <= SAFE_RADIUS);
                if (alpha == 255 && pixel != Color.BLACK) visiblePixels++;
            }
        }
        assertTrue("The mark must be visible on black", visiblePixels > MIN_VISIBLE_PIXELS);
        File renderDirectory = context.getExternalFilesDir(null);
        assertNotNull("The emulator must provide an external files directory", renderDirectory);
        for (String shape : new String[]{"circle", "squircle", "rounded-square"}) {
            Bitmap rendered = render(icon, shape);
            File file = new File(renderDirectory, "icon-" + shape + ".png");
            try (FileOutputStream output = new FileOutputStream(file)) {
                assertTrue("Could not write " + file, rendered.compress(Bitmap.CompressFormat.PNG, 100, output));
            }
        }
    }

    private Bitmap renderLayer(Drawable layer) {
        Bitmap bitmap = Bitmap.createBitmap(LAYER_SIZE, LAYER_SIZE, Bitmap.Config.ARGB_8888);
        layer.setBounds(0, 0, LAYER_SIZE, LAYER_SIZE);
        layer.draw(new Canvas(bitmap));
        return bitmap;
    }

    private Bitmap render(AdaptiveIconDrawable icon, String shape) {
        Bitmap bitmap = Bitmap.createBitmap(ICON_SIZE, ICON_SIZE, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        canvas.drawColor(Color.rgb(60, 60, 60));
        Path mask = new Path();
        if (shape.equals("circle")) {
            mask.addCircle(ICON_CENTER, ICON_CENTER, ICON_CENTER, Path.Direction.CW);
        } else if (shape.equals("rounded-square")) {
            mask.addRoundRect(new RectF(0, 0, ICON_SIZE, ICON_SIZE), 40, 40, Path.Direction.CW);
        } else {
            for (int degrees = 0; degrees <= 360; degrees++) {
                double angle = Math.toRadians(degrees);
                double cosine = Math.cos(angle);
                double sine = Math.sin(angle);
                float x = ICON_CENTER + (float) (ICON_CENTER * Math.copySign(Math.sqrt(Math.abs(cosine)), cosine));
                float y = ICON_CENTER + (float) (ICON_CENTER * Math.copySign(Math.sqrt(Math.abs(sine)), sine));
                if (degrees == 0) {
                    mask.moveTo(x, y);
                } else {
                    mask.lineTo(x, y);
                }
            }
            mask.close();
        }
        canvas.clipPath(mask);
        int layerInset = (int) (ICON_SIZE * AdaptiveIconDrawable.getExtraInsetFraction());
        int layerEnd = ICON_SIZE + layerInset;
        icon.getBackground().setBounds(-layerInset, -layerInset, layerEnd, layerEnd);
        icon.getForeground().setBounds(-layerInset, -layerInset, layerEnd, layerEnd);
        icon.getBackground().draw(canvas);
        icon.getForeground().draw(canvas);
        return bitmap;
    }
}
