package app.signagetool.tv;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/** The TV was switched on (a full start): open the signage. */
public class BootReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context c, Intent intent) {
        if (Prefs.url(c).isEmpty()) return;
        WakeService.sync(c);
        if (Prefs.startOnBoot(c)) WakeService.openSignage(c);
    }
}
