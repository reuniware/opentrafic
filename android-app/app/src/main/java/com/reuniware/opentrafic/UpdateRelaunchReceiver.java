package com.reuniware.opentrafic;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;

/**
 * Rouvre l'application après une mise à jour installée depuis l'application elle-même.
 *
 * Android tue le processus de l'appli au moment où l'APK est remplacé : le code de l'ancienne
 * version ne peut donc rien faire après l'installation. Ce receiver, déclaré dans le manifeste,
 * est réveillé par le système (broadcast MY_PACKAGE_REPLACED) dès que la nouvelle version est en
 * place. Il n'agit que si l'installation a été lancée par l'application (drapeau « relaunch_at »
 * écrit juste avant la demande d'installation) et si elle a eu lieu récemment.
 *
 * Android 10 et plus interdit de démarrer une activité depuis l'arrière-plan : la relance directe
 * n'aboutit alors pas. Une notification est donc toujours posée en même temps : un toucher suffit
 * à rouvrir l'appli (un PendingIntent système est autorisé). Elle s'efface toute seule dès que
 * l'application s'ouvre (MainActivity.onCreate).
 */
public class UpdateRelaunchReceiver extends BroadcastReceiver {
    static final String KEY_RELAUNCH_AT = "relaunch_at";   // dans les préférences « updates »
    static final String CHANNEL_ID = "maj";
    static final int NOTIF_ID = 1001;
    private static final long RELAUNCH_TTL_MS = 30 * 60 * 1000L;   // 30 minutes pour installer

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || !Intent.ACTION_MY_PACKAGE_REPLACED.equals(intent.getAction())) return;
        SharedPreferences sp = context.getSharedPreferences(MainActivity.PREFS, Context.MODE_PRIVATE);
        long asked = sp.getLong(KEY_RELAUNCH_AT, 0L);
        if (asked <= 0L) return;   // installation à la main (hors mise à jour intégrée) : on ne rouvre pas
        sp.edit().remove(KEY_RELAUNCH_AT).commit();
        if (System.currentTimeMillis() - asked > RELAUNCH_TTL_MS) return;

        Intent launch = context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());
        if (launch == null) launch = new Intent(context, MainActivity.class);
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TASK);

        // 1) notification : un toucher rouvre l'appli, même quand Android bloque le démarrage direct
        try { postNotification(context, launch); } catch (Exception ignored) {}
        // 2) relance directe : acceptée jusqu'à Android 9 ; ignorée sans erreur par Android 10+
        try { context.startActivity(launch); } catch (Exception ignored) {}
    }

    private void postNotification(Context context, Intent launch) {
        NotificationManager nm = (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            return;   // notifications refusées : l'écran d'Android propose aussi « Ouvrir »
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationChannel ch = new NotificationChannel(CHANNEL_ID, "Mises à jour", NotificationManager.IMPORTANCE_HIGH);
            ch.setDescription("Fin d'une mise à jour d'OpenTrafic");
            nm.createNotificationChannel(ch);
        }
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent pi = PendingIntent.getActivity(context, 0, launch, piFlags);
        Notification.Builder b = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                ? new Notification.Builder(context, CHANNEL_ID)
                : new Notification.Builder(context);
        b.setSmallIcon(android.R.drawable.stat_sys_download_done)
                .setContentTitle("OpenTrafic a été mise à jour")
                .setContentText("Touchez pour rouvrir l'application.")
                .setContentIntent(pi)
                .setAutoCancel(true)
                .setPriority(Notification.PRIORITY_HIGH);
        nm.notify(NOTIF_ID, b.build());
    }
}
