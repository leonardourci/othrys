package app.othrys.mobile;

import android.content.Context;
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
import static org.junit.Assert.*;

@RunWith(AndroidJUnit4.class)
public class LauncherIconTest {
    @Test
    @SdkSuppress(minSdkVersion = 26)
    public void masksKeepABlackRingAndTheMarkInsideTheSafeZone() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Drawable installed = context.getPackageManager().getApplicationIcon(context.getPackageName());
        assertTrue("Launcher must use an adaptive icon", installed instanceof AdaptiveIconDrawable);
        AdaptiveIconDrawable icon = (AdaptiveIconDrawable) installed;
        Bitmap foreground = Bitmap.createBitmap(432, 432, Bitmap.Config.ARGB_8888);
        icon.getForeground().setBounds(0, 0, 432, 432);
        icon.getForeground().draw(new Canvas(foreground));
        int pixels = 0;
        for (int y = 0; y < 432; y++) {
            for (int x = 0; x < 432; x++) {
                if (Color.alpha(foreground.getPixel(x, y)) == 0) continue;
                pixels++;
                double radius = Math.hypot(x - 216, y - 216);
                assertTrue("Gold must remain inside the 66dp safe circle", radius <= 132);
            }
        }
        assertTrue("The foreground must contain a mark", pixels > 1000);
        if (Build.VERSION.SDK_INT >= 33) assertNotNull("Themed icons need a monochrome layer", icon.getMonochrome());
        for (String shape : new String[]{"circle", "squircle", "rounded-square"}) {
            Bitmap rendered = render(icon, shape);
            assertEquals("Ring at top", Color.BLACK, rendered.getPixel(108, 4));
            assertEquals("Ring at bottom", Color.BLACK, rendered.getPixel(108, 211));
            assertEquals("Ring at left", Color.BLACK, rendered.getPixel(4, 108));
            assertEquals("Ring at right", Color.BLACK, rendered.getPixel(211, 108));
            File file = new File(context.getExternalFilesDir(null), "icon-" + shape + ".png");
            try (FileOutputStream output = new FileOutputStream(file)) {
                rendered.compress(Bitmap.CompressFormat.PNG, 100, output);
            }
        }
    }

    private Bitmap render(AdaptiveIconDrawable icon, String shape) {
        Bitmap bitmap = Bitmap.createBitmap(216, 216, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(bitmap);
        canvas.drawColor(Color.rgb(60, 60, 60));
        Path mask = new Path();
        if (shape.equals("circle")) {
            mask.addCircle(108, 108, 108, Path.Direction.CW);
        } else if (shape.equals("rounded-square")) {
            mask.addRoundRect(new RectF(0, 0, 216, 216), 40, 40, Path.Direction.CW);
        } else {
            for (int degrees = 0; degrees <= 360; degrees++) {
                double angle = Math.toRadians(degrees);
                double cosine = Math.cos(angle);
                double sine = Math.sin(angle);
                float x = 108 + (float) (108 * Math.signum(cosine) * Math.sqrt(Math.abs(cosine)));
                float y = 108 + (float) (108 * Math.signum(sine) * Math.sqrt(Math.abs(sine)));
                if (degrees == 0) mask.moveTo(x, y); else mask.lineTo(x, y);
            }
            mask.close();
        }
        canvas.clipPath(mask);
        icon.getBackground().setBounds(-54, -54, 270, 270);
        icon.getForeground().setBounds(-54, -54, 270, 270);
        icon.getBackground().draw(canvas);
        icon.getForeground().draw(canvas);
        return bitmap;
    }
}
