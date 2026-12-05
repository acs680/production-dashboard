package app.signagetool.tv;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;

/**
 * Most TVs don't fully restart when switched off with the remote; they sleep, and wake on the home screen. This
 * stays in the background, listens for the screen coming back on, and opens the signage again.
 */
public class WakeService extends Service {
    private static final String CHANNEL = "signage";
    private final Handler handler = new Handler(Looper.getMainLooper());
    private BroadcastReceiver screenOn;

    /** Start or stop this to match the settings. */
    static void sync(Context c) {
        Intent i = new Intent(c, WakeService.class);
        try {
            if (Prefs.returnOnWake(c) && !Prefs.url(c).isEmpty()) {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) c.startForegroundService(i); else c.startService(i);
            } else {
                c.stopService(i);
            }
        } catch (RuntimeException ignored) {
            // not allowed to start from here on this Android version: the signage still runs, without the wake helper
        }
    }

    static void openSignage(Context c) {
        Intent i = new Intent(c, MainActivity.class);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_REORDER_TO_FRONT);
        try { c.startActivity(i); } catch (RuntimeException ignored) { /* blocked: see "Allow starting by itself" */ }
    }

    @Override
    public void onCreate() {
        super.onCreate();
        Notification.Builder b;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = getSystemService(NotificationManager.class);
            nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Signage", NotificationManager.IMPORTANCE_MIN));
            b = new Notification.Builder(this, CHANNEL);
        } else {
            b = new Notification.Builder(this);
        }
        Notification n = b.setContentTitle("Signage Player").setContentText("Brings the signage back when the TV wakes")
                .setSmallIcon(R.drawable.icon).setOngoing(true).build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(1, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(1, n);

        screenOn = new BroadcastReceiver() {
            @Override public void onReceive(Context c, Intent intent) {
                if (!Prefs.returnOnWake(c)) return;
                // after the TV's own home screen has come up
                handler.postDelayed(() -> openSignage(WakeService.this), 4000);
            }
        };
        IntentFilter f = new IntentFilter(Intent.ACTION_SCREEN_ON);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(screenOn, f, Context.RECEIVER_NOT_EXPORTED);
        else registerReceiver(screenOn, f);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        handler.removeCallbacksAndMessages(null);
        if (screenOn != null) unregisterReceiver(screenOn);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
