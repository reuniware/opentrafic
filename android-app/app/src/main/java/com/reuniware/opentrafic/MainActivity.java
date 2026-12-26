package com.reuniware.opentrafic;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.DialogInterface;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.hardware.Sensor;
import android.hardware.SensorEvent;
import android.hardware.SensorEventListener;
import android.hardware.SensorManager;
import android.location.LocationManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.Settings;
import android.speech.tts.TextToSpeech;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.GeolocationPermissions;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;

public class MainActivity extends Activity implements SensorEventListener {
    private static final int REQ_LOCATION = 42;
    private static final int REQ_NOTIF = 43;
    private static final int REQ_BT = 44;
    static final String PREFS = "updates";
    private static final String VERSION_URL = "https://opentrafic-apk-sejnqq.freebuff.site/version.json";
    private static final String INSTALL_RESULT_ACTION = "com.reuniware.opentrafic.INSTALL_RESULT";

    private WebView webView;
    // guidage vocal : le WebView Android n'a pas de voix web, on utilise le moteur vocal du téléphone
    private TextToSpeech tts;
    private boolean ttsReady = false;
    private String pendingOrigin;
    private GeolocationPermissions.Callback pendingCallback;

    // relais entre téléphones sans réseau (Bluetooth basse consommation)
    private RelayBle relay;
    private boolean relayWanted = false;

    private boolean waitingInstallPermission = false;
    private String pendingApkUrl;
    private String pendingVersionName;
    private BroadcastReceiver installReceiver;
    private boolean updating = false;

    private boolean permissionPromptDone = false;
    private boolean gpsPromptDone = false;

    // accéléromètre : détection d'arrêt de la voiture (mode tunnel)
    private static final float STOP_STD = 0.18f;     // m/s² : en dessous, le téléphone ne bouge plus
    private static final float MOVE_STD = 0.35f;     // m/s² : au-dessus, la voiture roule
    private static final float MOVE_PEAK = 2.0f;     // m/s² : à-coup net = la voiture roule
    private static final int WIN_SIZE = 40;          // ~2 s à 20 Hz
    private static final int STOP_FRAMES = 8;        // ~0,5 s de plus avant de conclure à l'arrêt

    private SensorManager sensorManager;
    private Sensor accelSensor;
    private int accelType = -1;
    private boolean motionRequested = false;
    private boolean motionListening = false;
    private boolean carStopped = false;
    private boolean gravInit = false;
    private final float[] grav = new float[3];
    private final float[] win = new float[WIN_SIZE];
    private int winIdx = 0;
    private int winCount = 0;
    private int stillFrames = 0;
    private long lastMotionNotify = 0;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // l'appli vient d'être rouverte (souvent après une mise à jour) : la notification « mise à jour » n'a plus lieu d'être
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(UpdateRelaunchReceiver.NOTIF_ID);
        } catch (Exception ignored) {}
        webView = new WebView(this);
        setContentView(webView, new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setGeolocationEnabled(true);
        // les fichiers de l'appli (file:///android_asset) restent lisibles sans ouvrir les autres fichiers du téléphone
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        // les liens externes (Infos trajet, etc.) s'ouvrent dans le navigateur, pas à la place de l'appli
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, String url) {
                return openExternal(url);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, android.webkit.WebResourceRequest req) {
                return openExternal(req.getUrl().toString());
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onGeolocationPermissionsShowPrompt(String origin,
                    GeolocationPermissions.Callback callback) {
                if (hasLocationPermission()) {
                    callback.invoke(origin, true, false);
                } else {
                    pendingOrigin = origin;
                    pendingCallback = callback;
                    requestPermissions(new String[]{
                            Manifest.permission.ACCESS_FINE_LOCATION,
                            Manifest.permission.ACCESS_COARSE_LOCATION
                    }, REQ_LOCATION);
                }
            }
        });

        // Relais Bluetooth : la page fournit les paquets à donner et reçoit ceux des voisins
        relay = new RelayBle(this, new RelayBle.Listener() {
            @Override
            public void onStatus(boolean on, int peers, String msg) {
                if (webView == null) return;
                JSONObject o = new JSONObject();
                try {
                    o.put("on", on);
                    o.put("peers", peers);
                    if (msg != null) o.put("msg", msg);
                } catch (Exception ignored) {}
                webView.evaluateJavascript("window.otRelayStatus && window.otRelayStatus(" + o.toString() + ")", null);
            }

            @Override
            public void onPackets(String lines) {
                if (webView == null || lines == null) return;
                try {
                    webView.evaluateJavascript("window.otRelayIn && window.otRelayIn(" + JSONObject.quote(lines) + ")", null);
                } catch (Exception ignored) {}
            }
        });

        // moteur vocal Android (voix française) pour le guidage
        try {
            tts = new TextToSpeech(this, new TextToSpeech.OnInitListener() {
                @Override
                public void onInit(int status) {
                    if (status == TextToSpeech.SUCCESS && tts != null) {
                        try {
                            int r = tts.setLanguage(Locale.FRENCH);
                            ttsReady = (r != TextToSpeech.LANG_MISSING_DATA && r != TextToSpeech.LANG_NOT_SUPPORTED);
                        } catch (Exception ignored) { ttsReady = false; }
                    }
                }
            });
        } catch (Exception ignored) { tts = null; }

        // Pont entre la page (JavaScript) et Android
        webView.addJavascriptInterface(new Object() {
            @JavascriptInterface
            public void speak(final String text) {
                if (text == null || text.length() == 0) return;
                final String t = text.length() > 400 ? text.substring(0, 400) : text;
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            if (tts == null || !ttsReady) return;
                            tts.speak(t, TextToSpeech.QUEUE_FLUSH, null, "opentrafic");
                        } catch (Exception ignored) {}
                    }
                });
            }

            @JavascriptInterface
            public void stopSpeak() {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try { if (tts != null) tts.stop(); } catch (Exception ignored) {}
                    }
                });
            }

            @JavascriptInterface
            public void openLocationSettings() {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS));
                        } catch (Exception e) {
                            Toast.makeText(MainActivity.this,
                                    "Ouvrez les réglages du téléphone pour activer la localisation",
                                    Toast.LENGTH_LONG).show();
                        }
                    }
                });
            }

            @JavascriptInterface
            public void requestLocationPermission() {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        requestPermissions(new String[]{
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION
                        }, REQ_LOCATION);
                    }
                });
            }

            @JavascriptInterface
            public void startMotionWatch() {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        beginMotion();
                    }
                });
            }

            @JavascriptInterface
            public void stopMotionWatch() {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        endMotion();
                    }
                });
            }

            @JavascriptInterface
            public void relayStart() {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        startRelay();
                    }
                });
            }

            @JavascriptInterface
            public void relayStop() {
                runOnUiThread(new Runnable() {
                    @Override
                    public void run() {
                        relayWanted = false;
                        if (relay != null) relay.stop();
                    }
                });
            }

            @JavascriptInterface
            public void relaySetOutbox(final String text) {
                if (relay != null) relay.setOutbox(text);
            }
        }, "Android");

        registerInstallReceiver();

        webView.loadUrl("file:///android_asset/index.html");

        // build F-Droid : pas de mise à jour intégrée (c'est F-Droid qui met à jour,
        // et son APK est signé avec une autre clé : l'installer par-dessus échouerait)
        if (!isFdroidBuild()) {
            webView.postDelayed(new Runnable() {
                @Override
                public void run() {
                    checkForUpdate();
                }
            }, 1500);
        }
    }

    // ---------- accéléromètre : la voiture est-elle à l'arrêt ? ----------

    private void beginMotion() {
        motionRequested = true;
        if (motionListening) return;
        if (sensorManager == null) sensorManager = (SensorManager) getSystemService(Context.SENSOR_SERVICE);
        if (sensorManager == null) return;
        accelSensor = sensorManager.getDefaultSensor(Sensor.TYPE_LINEAR_ACCELERATION);
        if (accelSensor != null) {
            accelType = Sensor.TYPE_LINEAR_ACCELERATION;
        } else {
            accelSensor = sensorManager.getDefaultSensor(Sensor.TYPE_ACCELEROMETER);
            accelType = Sensor.TYPE_ACCELEROMETER;
        }
        if (accelSensor == null) { accelType = -1; return; }
        gravInit = false;
        winIdx = 0;
        winCount = 0;
        stillFrames = 0;
        carStopped = false;
        lastMotionNotify = SystemClock.elapsedRealtime();
        motionListening = sensorManager.registerListener(this, accelSensor, SensorManager.SENSOR_DELAY_UI);
    }

    private void endMotion() {
        motionRequested = false;
        if (motionListening && sensorManager != null) sensorManager.unregisterListener(this);
        motionListening = false;
        carStopped = false;
    }

    @Override
    public void onSensorChanged(SensorEvent event) {
        if (!motionListening || event == null || event.sensor == null || accelType < 0) return;
        if (event.sensor.getType() != accelType) return;
        float x = event.values[0], y = event.values[1], z = event.values[2];
        if (accelType == Sensor.TYPE_ACCELEROMETER) {
            // retire la gravité (filtre passe-bas)
            if (!gravInit) { grav[0] = x; grav[1] = y; grav[2] = z; gravInit = true; }
            grav[0] = 0.9f * grav[0] + 0.1f * x;
            grav[1] = 0.9f * grav[1] + 0.1f * y;
            grav[2] = 0.9f * grav[2] + 0.1f * z;
            x -= grav[0]; y -= grav[1]; z -= grav[2];
        }
        double mag = Math.sqrt((double) x * x + (double) y * y + (double) z * z);
        win[winIdx] = (float) mag;
        winIdx = (winIdx + 1) % WIN_SIZE;
        if (winCount < WIN_SIZE) winCount++;
        if (winCount < WIN_SIZE) return;

        double sum = 0, sum2 = 0;
        for (int i = 0; i < WIN_SIZE; i++) { sum += win[i]; sum2 += (double) win[i] * win[i]; }
        double mean = sum / WIN_SIZE;
        double var = sum2 / WIN_SIZE - mean * mean;
        float std = (float) Math.sqrt(Math.max(0, var));

        long now = SystemClock.elapsedRealtime();
        boolean changed = false;
        if (!carStopped) {
            if (std < STOP_STD) {
                stillFrames++;
                if (stillFrames >= STOP_FRAMES) { carStopped = true; changed = true; }
            } else {
                stillFrames = 0;
            }
        } else if (std > MOVE_STD || mag > MOVE_PEAK) {
            carStopped = false;
            stillFrames = 0;
            changed = true;
        }
        if (changed || now - lastMotionNotify >= 2000) {
            lastMotionNotify = now;
            notifyMotion();
        }
    }

    @Override
    public void onAccuracyChanged(Sensor sensor, int accuracy) {}

    private void notifyMotion() {
        final WebView wv = webView;
        if (wv == null) return;
        final boolean stopped = carStopped;
        wv.post(new Runnable() {
            @Override
            public void run() {
                wv.evaluateJavascript("window.otMotion && window.otMotion(" + (stopped ? "true" : "false") + ")", null);
            }
        });
    }

    // renvoie true si le lien a été confié au navigateur (tout sauf les pages locales de l'appli)
    private boolean openExternal(String url) {
        if (url == null) return false;
        if (url.startsWith("file:///android_asset/")) return false;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception ignored) {}
        return true;
    }

    private boolean hasLocationPermission() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return true;
        return checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION)
                == PackageManager.PERMISSION_GRANTED
                || checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean isLocationEnabled() {
        LocationManager lm = (LocationManager) getSystemService(Context.LOCATION_SERVICE);
        if (lm == null) return false;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            return lm.isLocationEnabled();
        }
        return lm.isProviderEnabled(LocationManager.GPS_PROVIDER)
                || lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER);
    }

    // ---------- dialogue d'activation de la localisation ----------

    private void showPermissionDialog() {
        if (isFinishing()) return;
        new AlertDialog.Builder(this)
                .setTitle("Autorisation de localisation")
                .setMessage("OpenTrafic a besoin de votre position pour afficher la carte et signaler un événement. Autoriser la localisation ?")
                .setPositiveButton("Autoriser", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        requestPermissions(new String[]{
                                Manifest.permission.ACCESS_FINE_LOCATION,
                                Manifest.permission.ACCESS_COARSE_LOCATION
                        }, REQ_LOCATION);
                    }
                })
                .setNegativeButton("Plus tard", null)
                .setCancelable(true)
                .show();
    }

    private void showGpsDialog() {
        if (isFinishing()) return;
        new AlertDialog.Builder(this)
                .setTitle("Activez la localisation")
                .setMessage("Le GPS est désactivé. Voulez-vous ouvrir les réglages pour l'activer ?")
                .setPositiveButton("Ouvrir les réglages", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        try {
                            startActivity(new Intent(Settings.ACTION_LOCATION_SOURCE_SETTINGS));
                        } catch (Exception e) {
                            Toast.makeText(MainActivity.this,
                                    "Ouvrez les réglages du téléphone pour activer la localisation",
                                    Toast.LENGTH_LONG).show();
                        }
                    }
                })
                .setNegativeButton("Plus tard", null)
                .setCancelable(true)
                .show();
    }

    // relais entre téléphones : demande l'autorisation Bluetooth (Android 12+) puis démarre
    private void startRelay() {
        if (relay == null) return;
        if (Build.VERSION.SDK_INT >= 31) {
            String[] need = new String[]{
                    Manifest.permission.BLUETOOTH_SCAN,
                    Manifest.permission.BLUETOOTH_CONNECT,
                    Manifest.permission.BLUETOOTH_ADVERTISE
            };
            boolean missing = false;
            for (String p : need) {
                if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing = true;
            }
            if (missing) {
                relayWanted = true;
                requestPermissions(need, REQ_BT);
                return;
            }
        }
        relayWanted = false;
        relay.start();
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode == REQ_BT) {
            if (relayWanted) {
                relayWanted = false;
                boolean ok = grantResults != null && grantResults.length > 0;
                if (grantResults != null) {
                    for (int r : grantResults) if (r != PackageManager.PERMISSION_GRANTED) ok = false;
                }
                if (ok && relay != null) {
                    relay.start();
                } else if (webView != null) {
                    webView.evaluateJavascript("window.otRelayStatus && window.otRelayStatus({on:false,peers:0,msg:\"Autorisation Bluetooth refusée\"})", null);
                }
            }
            return;
        }
        if (requestCode == REQ_NOTIF) {
            // réponse à la demande de notifications (mise à jour) : on poursuit l'installation, accordée ou non
            String url = pendingApkUrl;
            String name = pendingVersionName;
            pendingApkUrl = null;
            pendingVersionName = null;
            if (url != null) continueUpdate(name, url);
            return;
        }
        boolean granted = hasLocationPermission();
        if (requestCode == REQ_LOCATION && pendingCallback != null) {
            pendingCallback.invoke(pendingOrigin, granted, false);
            pendingCallback = null;
            pendingOrigin = null;
        }
        if (granted && !isLocationEnabled() && !gpsPromptDone) {
            gpsPromptDone = true;
            showGpsDialog();
        }
        if (webView != null) {
            webView.evaluateJavascript("window.otOnResume && window.otOnResume()", null);
        }
    }

    // ---------- vérification et installation des mises à jour ----------

    // le fichier assets/fdroid-build.txt n'existe que dans l'APK construit par build-fdroid.sh
    private boolean isFdroidBuild() {
        try {
            InputStream in = getAssets().open("fdroid-build.txt");
            in.close();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private void checkForUpdate() {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    HttpURLConnection c = (HttpURLConnection) new URL(
                            VERSION_URL + "?t=" + System.currentTimeMillis()).openConnection();
                    c.setConnectTimeout(8000);
                    c.setReadTimeout(8000);
                    c.setRequestProperty("Accept", "application/json");
                    c.setUseCaches(false);
                    if (c.getResponseCode() != 200) {
                        c.disconnect();
                        return;
                    }
                    BufferedReader br = new BufferedReader(
                            new InputStreamReader(c.getInputStream(), "UTF-8"));
                    StringBuilder sb = new StringBuilder();
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                    br.close();
                    c.disconnect();

                    JSONObject o = new JSONObject(sb.toString());
                    final int latest = o.optInt("versionCode", 0);
                    final String latestName = o.optString("versionName", "");
                    final String apkUrl = o.optString("apkUrl", "");
                    final String notes = o.optString("notes", "");

                    final int current = getPackageManager().getPackageInfo(getPackageName(), 0).versionCode;
                    final String currentName = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
                    SharedPreferences sp = getSharedPreferences(PREFS, MODE_PRIVATE);
                    int skipped = sp.getInt("skipped", 0);

                    if (latest > current && apkUrl.length() > 0 && skipped < latest) {
                        runOnUiThread(new Runnable() {
                            @Override
                            public void run() {
                                showUpdateDialog(latest, latestName, apkUrl, notes, currentName);
                            }
                        });
                    }
                } catch (Exception ignored) {
                    // pas de réseau ou serveur indisponible : on réessaiera au prochain lancement
                }
            }
        }).start();
    }

    private void showUpdateDialog(final int latestCode, final String latestName,
                                  final String apkUrl, final String notes, String currentName) {
        if (isFinishing()) return;
        StringBuilder msg = new StringBuilder();
        msg.append("La version ").append(latestName).append(" est disponible (vous avez la ")
                .append(currentName).append(").");
        if (notes != null && notes.length() > 0) {
            msg.append("\n\n").append(notes);
        }
        msg.append("\n\nTélécharger et installer la mise à jour maintenant ?");
        msg.append("\n\nAprès l'installation, l'application se rouvre : automatiquement, ou en touchant la notification « OpenTrafic a été mise à jour ».");

        new AlertDialog.Builder(this)
                .setTitle("Mise à jour disponible")
                .setMessage(msg.toString())
                .setPositiveButton("Télécharger et installer", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        startUpdate(latestCode, latestName, apkUrl);
                    }
                })
                .setNegativeButton("Plus tard", new DialogInterface.OnClickListener() {
                    @Override
                    public void onClick(DialogInterface dialog, int which) {
                        getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                                .putInt("skipped", latestCode).apply();
                    }
                })
                .setCancelable(true)
                .show();
    }

    private void startUpdate(int latestCode, String latestName, String apkUrl) {
        // Android 13+ : la notification qui permet de rouvrir l'appli après l'installation demande cette autorisation
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission("android.permission.POST_NOTIFICATIONS") != PackageManager.PERMISSION_GRANTED) {
            pendingVersionName = latestName;
            pendingApkUrl = apkUrl;
            Toast.makeText(this,
                    "Autorisez les notifications : elles servent à rouvrir l'application après la mise à jour",
                    Toast.LENGTH_LONG).show();
            requestPermissions(new String[]{"android.permission.POST_NOTIFICATIONS"}, REQ_NOTIF);
            return;
        }
        continueUpdate(latestName, apkUrl);
    }

    private void continueUpdate(String latestName, String apkUrl) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getPackageManager().canRequestPackageInstalls()) {
            waitingInstallPermission = true;
            pendingVersionName = latestName;
            pendingApkUrl = apkUrl;
            Toast.makeText(this,
                    "Autorisez l'installation depuis OpenTrafic, puis revenez dans l'application",
                    Toast.LENGTH_LONG).show();
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName())));
            } catch (Exception e) {
                Toast.makeText(this, "Ouvrez les réglages pour autoriser les sources inconnues",
                        Toast.LENGTH_LONG).show();
            }
            return;
        }
        downloadAndInstall(latestName, apkUrl);
    }

    // télécharge l'APK dans le cache privé de l'appli puis le passe à l'installateur système
    private void downloadAndInstall(final String versionName, final String apkUrl) {
        if (updating) return;
        updating = true;
        Toast.makeText(this, "Téléchargement de la mise à jour…", Toast.LENGTH_SHORT).show();
        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection c = null;
                InputStream in = null;
                FileOutputStream out = null;
                try {
                    File apk = new File(getCacheDir(), "update.apk");
                    if (apk.exists()) apk.delete();
                    c = (HttpURLConnection) new URL(apkUrl).openConnection();
                    c.setConnectTimeout(15000);
                    c.setReadTimeout(30000);
                    c.setRequestProperty("Accept", "application/vnd.android.package-archive");
                    c.setInstanceFollowRedirects(true);
                    if (c.getResponseCode() != 200) throw new Exception("HTTP " + c.getResponseCode());
                    int expected = c.getContentLength();
                    in = c.getInputStream();
                    out = new FileOutputStream(apk);
                    byte[] buf = new byte[32768];
                    int n, total = 0;
                    while ((n = in.read(buf)) > 0) {
                        out.write(buf, 0, n);
                        total += n;
                    }
                    out.flush();
                    out.getFD().sync();
                    if (expected > 0 && total != expected) throw new Exception("taille incomplète");
                    if (total < 1024) throw new Exception("fichier vide");
                    commitInstall(apk);
                    updating = false;
                } catch (final Exception e) {
                    updating = false;
                    runOnUiThread(new Runnable() {
                        @Override
                        public void run() {
                            Toast.makeText(MainActivity.this,
                                    "Mise à jour automatique impossible (" + e.getMessage()
                                            + "). Ouverture de la page de téléchargement.",
                                    Toast.LENGTH_LONG).show();
                            try {
                                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(apkUrl)));
                            } catch (Exception ignored) {}
                        }
                    });
                } finally {
                    try { if (in != null) in.close(); } catch (Exception ignored) {}
                    try { if (out != null) out.close(); } catch (Exception ignored) {}
                    if (c != null) c.disconnect();
                }
            }
        }).start();
    }

    // PackageInstaller : le système lit directement le flux de l'APK, puis demande confirmation à l'utilisateur
    private void commitInstall(File apk) throws Exception {
        PackageInstaller installer = getPackageManager().getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setSize(apk.length());
        int sessionId = installer.createSession(params);
        PackageInstaller.Session session = installer.openSession(sessionId);
        boolean ok = false;
        try {
            InputStream in = new FileInputStream(apk);
            OutputStream out = session.openWrite("base.apk", 0, apk.length());
            try {
                byte[] buf = new byte[32768];
                int n;
                while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
                out.flush();
                session.fsync(out);
            } finally {
                try { in.close(); } catch (Exception ignored) {}
                try { out.close(); } catch (Exception ignored) {}
            }
            // l'appli va être tuée par Android pendant l'installation : on note qu'il faudra la rouvrir
            // (lu par UpdateRelaunchReceiver au moment du broadcast MY_PACKAGE_REPLACED)
            getSharedPreferences(PREFS, MODE_PRIVATE).edit()
                    .putLong(UpdateRelaunchReceiver.KEY_RELAUNCH_AT, System.currentTimeMillis()).commit();
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) flags |= PendingIntent.FLAG_MUTABLE;
            Intent intent = new Intent(INSTALL_RESULT_ACTION).setPackage(getPackageName());
            PendingIntent pi = PendingIntent.getBroadcast(this, sessionId, intent, flags);
            session.commit(pi.getIntentSender());
            ok = true;
        } finally {
            if (!ok) {
                try { session.abandon(); } catch (Exception ignored) {}
            }
            try { session.close(); } catch (Exception ignored) {}
        }
    }

    private void registerInstallReceiver() {
        installReceiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                if (intent == null || !INSTALL_RESULT_ACTION.equals(intent.getAction())) return;
                int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS, -1);
                if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                    Intent confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                    if (confirm != null) {
                        confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                        try { startActivity(confirm); } catch (Exception ignored) {}
                    }
                } else if (status == PackageInstaller.STATUS_SUCCESS) {
                    Toast.makeText(MainActivity.this, "Mise à jour installée", Toast.LENGTH_SHORT).show();
                } else if (status != -1) {
                    String msg = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                    String reason;
                    if (status == PackageInstaller.STATUS_FAILURE_CONFLICT) {
                        reason = "cette version n'a pas la même signature que celle installée. Désinstallez l'ancienne version une fois, puis installez celle-ci à la main";
                    } else if (status == PackageInstaller.STATUS_FAILURE_INVALID) {
                        reason = "fichier APK invalide (téléchargement incomplet ?)";
                    } else if (status == PackageInstaller.STATUS_FAILURE_INCOMPATIBLE) {
                        reason = "version d'Android incompatible";
                    } else if (status == PackageInstaller.STATUS_FAILURE_STORAGE) {
                        reason = "espace de stockage insuffisant";
                    } else if (status == PackageInstaller.STATUS_FAILURE_BLOCKED) {
                        reason = "installation bloquée par le système (autorisation refusée ?)";
                    } else {
                        reason = msg != null ? msg : ("code " + status);
                    }
                    Toast.makeText(MainActivity.this,
                            "Installation impossible : " + reason, Toast.LENGTH_LONG).show();
                }
            }
        };
        IntentFilter f = new IntentFilter(INSTALL_RESULT_ACTION);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(installReceiver, f, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(installReceiver, f);
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        // écran toujours allumé tant que l'appli est au premier plan
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        if (waitingInstallPermission) {
            waitingInstallPermission = false;
            boolean allowed = Build.VERSION.SDK_INT < Build.VERSION_CODES.O
                    || getPackageManager().canRequestPackageInstalls();
            if (allowed && pendingApkUrl != null) {
                String url = pendingApkUrl;
                String name = pendingVersionName;
                pendingApkUrl = null;
                pendingVersionName = null;
                continueUpdate(name, url);
            } else if (!allowed) {
                Toast.makeText(this,
                        "Sans l'autorisation d'installer des applications, la mise à jour ne peut pas s'installer",
                        Toast.LENGTH_LONG).show();
            }
        }

        boolean perm = hasLocationPermission();
        if (!perm && !permissionPromptDone) {
            permissionPromptDone = true;
            showPermissionDialog();
        } else if (perm && !isLocationEnabled() && !gpsPromptDone) {
            gpsPromptDone = true;
            showGpsDialog();
        }

        if (motionRequested && !motionListening) beginMotion();

        if (webView != null) {
            try { webView.onResume(); } catch (Exception ignored) {}
            webView.evaluateJavascript("window.otOnResume && window.otOnResume()", null);
        }
    }

    @Override
    protected void onPause() {
        super.onPause();
        // appli en arrière-plan : on met la page en pause (moins de réseau et de calcul inutiles)
        if (webView != null) {
            try { webView.onPause(); } catch (Exception ignored) {}
        }
        // appli en arrière-plan : on rend la main au réglage du téléphone
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        try { if (tts != null) tts.stop(); } catch (Exception ignored) {}
        if (motionListening && sensorManager != null) sensorManager.unregisterListener(this);
        motionListening = false;
    }

    @Override
    protected void onDestroy() {
        if (relay != null) {
            try { relay.stop(); } catch (Exception ignored) {}
        }
        if (motionListening && sensorManager != null) {
            try { sensorManager.unregisterListener(this); } catch (Exception ignored) {}
        }
        motionListening = false;
        if (tts != null) {
            try { tts.stop(); tts.shutdown(); } catch (Exception ignored) {}
            tts = null;
            ttsReady = false;
        }
        if (installReceiver != null) {
            try { unregisterReceiver(installReceiver); } catch (Exception ignored) {}
            installReceiver = null;
        }
        if (webView != null) {
            try {
                webView.loadUrl("about:blank");
                webView.destroy();
            } catch (Exception ignored) {}
            webView = null;
        }
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }
}
