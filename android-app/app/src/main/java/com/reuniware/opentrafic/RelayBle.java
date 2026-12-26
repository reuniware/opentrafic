package com.reuniware.opentrafic;

import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattServer;
import android.bluetooth.BluetoothGattServerCallback;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.le.AdvertiseCallback;
import android.bluetooth.le.AdvertiseData;
import android.bluetooth.le.AdvertiseSettings;
import android.bluetooth.le.BluetoothLeAdvertiser;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelUuid;

import java.io.ByteArrayOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Relais entre téléphones sans réseau (Bluetooth basse consommation).
 *
 * Chaque téléphone diffuse un petit service GATT et cherche les téléphones voisins qui le diffusent.
 * À chaque rencontre, il donne ses paquets en attente (lignes de texte fournies par la page) et
 * récupère ceux du voisin. Les paquets sont dédupliqués côté page (identifiant) et limités en
 * nombre de relais (ttl). Aucune donnée n'est interprétée ici : transport uniquement.
 *
 * Protocole sur la caractéristique CHR (octets UTF-8) :
 *   'A' + données : ajout d'un morceau du lot entrant
 *   'E'           : fin du lot entrant -> remis à la page
 *   'R' + offset  : le serveur place dans la caractéristique le morceau [offset, offset+chunk) de son lot
 */
public class RelayBle {

    public interface Listener {
        void onStatus(boolean on, int peers, String msg);
        void onPackets(String lines);
    }

    static final UUID SVC = UUID.fromString("6f70656e-7472-6166-6963-000000000010");
    static final UUID CHR = UUID.fromString("6f70656e-7472-6166-6963-000000000011");
    static final int MFG_ID = 0x0F71;
    private static final int MAX_TEXT = 900;            // taille max d'un lot échangé (octets)
    private static final int MAX_CHUNK = 180;
    private static final long PEER_COOLDOWN_MS = 45000;

    private final Context ctx;
    private final Listener listener;
    private final Handler main = new Handler(Looper.getMainLooper());

    private BluetoothAdapter adapter;
    private BluetoothLeAdvertiser advertiser;
    private BluetoothLeScanner scanner;
    private BluetoothGattServer server;
    private BluetoothGatt client;
    private boolean running = false;
    private boolean connecting = false;
    private final Map<String, Long> cooldown = new HashMap<>();
    private int peersSeen = 0;

    // serveur (ce que les voisins lisent) et boîte de réception
    private byte[] outboxBytes = new byte[0];
    private final ByteArrayOutputStream inboxBuf = new ByteArrayOutputStream();
    private byte[] charValue = new byte[0];
    private int serverChunk = 20;

    // client (ce téléphone lit le voisin)
    private int clientChunk = 20;
    private String phase = "";          // send | fin | readcmd | done
    private int sendOffset = 0;
    private byte[] myBytes = new byte[0];
    private int peerOffset = 0;
    private final ByteArrayOutputStream peerBuf = new ByteArrayOutputStream();

    public RelayBle(Context ctx, Listener listener) {
        this.ctx = ctx;
        this.listener = listener;
    }

    public void setOutbox(String text) {
        synchronized (this) {
            byte[] b = text == null ? new byte[0] : text.getBytes(StandardCharsets.UTF_8);
            if (b.length > MAX_TEXT) {
                byte[] t = new byte[MAX_TEXT];
                System.arraycopy(b, 0, t, 0, MAX_TEXT);
                b = t;
            }
            outboxBytes = b;
        }
    }

    public void start() {
        main.post(new Runnable() {
            @Override public void run() { startOnMain(); }
        });
    }

    public void stop() {
        main.post(new Runnable() {
            @Override public void run() {
                running = false;
                cleanup();
                status(false, null);
            }
        });
    }

    private void status(boolean on, String msg) {
        listener.onStatus(on, peersSeen, msg);
    }

    private void startOnMain() {
        if (running) return;
        try {
            if (!ctx.getPackageManager().hasSystemFeature(PackageManager.FEATURE_BLUETOOTH_LE)) {
                status(false, "Ce téléphone n'a pas le Bluetooth basse consommation");
                return;
            }
            BluetoothManager bm = (BluetoothManager) ctx.getSystemService(Context.BLUETOOTH_SERVICE);
            adapter = bm == null ? null : bm.getAdapter();
            if (adapter == null) { status(false, "Bluetooth indisponible sur ce téléphone"); return; }
            if (!adapter.isEnabled()) { status(false, "Activez le Bluetooth pour le relais entre téléphones"); return; }
            advertiser = adapter.getBluetoothLeAdvertiser();
            scanner = adapter.getBluetoothLeScanner();
            if (advertiser == null || scanner == null) { status(false, "Relais Bluetooth non supporté sur ce téléphone"); return; }

            BluetoothGattService svc = new BluetoothGattService(SVC, BluetoothGattService.SERVICE_TYPE_PRIMARY);
            BluetoothGattCharacteristic ch = new BluetoothGattCharacteristic(
                    CHR,
                    BluetoothGattCharacteristic.PROPERTY_READ | BluetoothGattCharacteristic.PROPERTY_WRITE,
                    BluetoothGattCharacteristic.PERMISSION_READ | BluetoothGattCharacteristic.PERMISSION_WRITE);
            svc.addCharacteristic(ch);
            server = bm.openGattServer(ctx, serverCb);
            if (server == null || !server.addService(svc)) {
                status(false, "Serveur Bluetooth impossible sur ce téléphone");
                cleanup();
                return;
            }
            running = true;
            startAdvertise();
            startScan();
            status(true, "Relais entre téléphones activé — recherche de téléphones voisins");
        } catch (SecurityException e) {
            status(false, "Autorisation Bluetooth refusée");
            cleanup();
        } catch (Exception e) {
            status(false, "Relais indisponible : " + e.getMessage());
            cleanup();
        }
    }

    private void cleanup() {
        try { if (scanner != null && adapter != null && adapter.isEnabled()) scanner.stopScan(scanCb); } catch (Exception ignored) {}
        try { if (advertiser != null) advertiser.stopAdvertising(advCb); } catch (Exception ignored) {}
        try { if (client != null) { client.disconnect(); client.close(); } } catch (Exception ignored) {}
        client = null;
        connecting = false;
        phase = "";
        try { if (server != null) server.close(); } catch (Exception ignored) {}
        server = null;
    }

    // ---------- diffusion + recherche ----------

    private void startAdvertise() {
        AdvertiseSettings settings = new AdvertiseSettings.Builder()
                .setAdvertiseMode(AdvertiseSettings.ADVERTISE_MODE_BALANCED)
                .setTxPowerLevel(AdvertiseSettings.ADVERTISE_TX_POWER_MEDIUM)
                .setConnectable(true)
                .setTimeout(0)
                .build();
        AdvertiseData data = new AdvertiseData.Builder()
                .addServiceUuid(new ParcelUuid(SVC))
                .addManufacturerData(MFG_ID, new byte[]{1, 0})
                .build();
        advertiser.startAdvertising(settings, data, advCb);
    }

    private void startScan() {
        ScanFilter f = new ScanFilter.Builder().setServiceUuid(new ParcelUuid(SVC)).build();
        List<ScanFilter> filters = new ArrayList<>();
        filters.add(f);
        ScanSettings st = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_BALANCED).build();
        scanner.startScan(filters, st, scanCb);
    }

    private final AdvertiseCallback advCb = new AdvertiseCallback() {
        @Override public void onStartFailure(int errorCode) {
            main.post(new Runnable() {
                @Override public void run() {
                    if (running) status(true, "Diffusion Bluetooth refusée par le système");
                }
            });
        }
    };

    private final ScanCallback scanCb = new ScanCallback() {
        @Override public void onScanResult(int callbackType, ScanResult result) {
            if (result == null || result.getDevice() == null) return;
            final BluetoothDevice dev = result.getDevice();
            main.post(new Runnable() {
                @Override public void run() { onPeer(dev); }
            });
        }
        @Override public void onScanFailed(int errorCode) { }
    };

    private void onPeer(BluetoothDevice dev) {
        if (!running || connecting || client != null || server == null) return;
        String addr;
        try { addr = dev.getAddress(); } catch (Exception e) { return; }
        if (addr == null) return;
        long now = System.currentTimeMillis();
        Long until = cooldown.get(addr);
        if (until != null && now < until) return;
        cooldown.put(addr, now + PEER_COOLDOWN_MS);
        try {
            connecting = true;
            client = dev.connectGatt(ctx, false, clientCb, BluetoothDevice.TRANSPORT_LE);
            if (client == null) connecting = false;
        } catch (SecurityException e) {
            connecting = false;
            client = null;
        } catch (Exception e) {
            connecting = false;
            client = null;
        }
    }

    // ---------- côté client : lire le voisin, lui donner mon lot ----------

    private final BluetoothGattCallback clientCb = new BluetoothGattCallback() {
        @Override
        public void onConnectionStateChange(final BluetoothGatt g, int status, final int newState) {
            main.post(new Runnable() {
                @Override public void run() {
                    if (g != client) { try { g.close(); } catch (Exception ignored) {} return; }
                    if (newState == BluetoothGatt.STATE_CONNECTED) {
                        connecting = false;
                        try { g.requestMtu(185); } catch (Exception e) { endClient(g); }
                    } else if (newState == BluetoothGatt.STATE_DISCONNECTED) {
                        endClient(g);
                    }
                }
            });
        }

        @Override
        public void onMtuChanged(final BluetoothGatt g, final int mtu, int status) {
            main.post(new Runnable() {
                @Override public void run() {
                    if (g != client) return;
                    clientChunk = Math.max(20, Math.min(MAX_CHUNK, mtu - 3));
                    try { if (g.discoverServices()) return; } catch (Exception e) { }
                    endClient(g);
                }
            });
        }

        @Override
        public void onServicesDiscovered(final BluetoothGatt g, int status) {
            main.post(new Runnable() {
                @Override public void run() {
                    if (g != client) return;
                    try {
                        if (g.getService(SVC) == null || g.getService(SVC).getCharacteristic(CHR) == null) {
                            endClient(g);
                            return;
                        }
                    } catch (Exception e) { endClient(g); return; }
                    beginSend(g);
                }
            });
        }

        @Override
        public void onCharacteristicWrite(final BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            main.post(new Runnable() {
                @Override public void run() { onClientWrite(g); }
            });
        }

        @Override
        public void onCharacteristicRead(final BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            final byte[] v = c != null && c.getValue() != null ? c.getValue() : new byte[0];
            main.post(new Runnable() {
                @Override public void run() { onClientRead(g, v); }
            });
        }

        @Override
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value, int status) {
            final byte[] v = value != null ? value : new byte[0];
            main.post(new Runnable() {
                @Override public void run() { onClientRead(g, v); }
            });
        }
    };

    private void beginSend(BluetoothGatt g) {
        try {
            byte[] src;
            synchronized (this) { src = outboxBytes; }
            myBytes = new byte[Math.min(src.length, MAX_TEXT)];
            System.arraycopy(src, 0, myBytes, 0, myBytes.length);
            peerBuf.reset();
            peerOffset = 0;
            sendOffset = 0;
            phase = "send";
            sendNext(g);
        } catch (Exception e) {
            endClient(g);
        }
    }

    private void sendNext(BluetoothGatt g) {
        int chunk = Math.max(4, clientChunk - 1);
        if (sendOffset < myBytes.length) {
            int n = Math.min(chunk, myBytes.length - sendOffset);
            byte[] frame = new byte[n + 1];
            frame[0] = 'A';
            System.arraycopy(myBytes, sendOffset, frame, 1, n);
            sendOffset += n;
            write(g, frame);
        } else {
            phase = "fin";
            write(g, new byte[]{'E'});
        }
    }

    private byte[] readCommand(int offset) {
        return ("R" + offset).getBytes(StandardCharsets.US_ASCII);
    }

    private void onClientWrite(BluetoothGatt g) {
        if (g != client) return;
        try {
            if ("send".equals(phase)) { sendNext(g); return; }
            if ("fin".equals(phase)) {
                phase = "readcmd";
                write(g, readCommand(peerOffset));
                return;
            }
            if ("readcmd".equals(phase)) {
                BluetoothGattService svc = g.getService(SVC);
                BluetoothGattCharacteristic c = svc == null ? null : svc.getCharacteristic(CHR);
                if (c == null || !g.readCharacteristic(c)) endClient(g);
            }
        } catch (Exception e) {
            endClient(g);
        }
    }

    private void onClientRead(BluetoothGatt g, byte[] value) {
        if (g != client) return;
        if (!"readcmd".equals(phase)) return;
        if (value == null || value.length == 0) { finishRead(g); return; }
        peerBuf.write(value, 0, value.length);
        peerOffset += value.length;
        if (peerBuf.size() >= MAX_TEXT) { finishRead(g); return; }
        write(g, readCommand(peerOffset));
    }

    private void finishRead(BluetoothGatt g) {
        phase = "done";
        byte[] all = peerBuf.toByteArray();
        peerBuf.reset();
        if (all.length > 0) {
            final String text = new String(all, StandardCharsets.UTF_8);
            peersSeen++;
            main.post(new Runnable() {
                @Override public void run() {
                    listener.onPackets(text);
                    status(true, null);
                }
            });
        }
        endClient(g);
    }

    private void write(BluetoothGatt g, byte[] value) {
        try {
            BluetoothGattService svc = g.getService(SVC);
            BluetoothGattCharacteristic c = svc == null ? null : svc.getCharacteristic(CHR);
            if (c == null) { endClient(g); return; }
            boolean ok;
            if (Build.VERSION.SDK_INT >= 33) {
                ok = g.writeCharacteristic(c, value, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT) == BluetoothGatt.GATT_SUCCESS;
            } else {
                c.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                c.setValue(value);
                ok = g.writeCharacteristic(c);
            }
            if (!ok) endClient(g);
        } catch (Exception e) {
            endClient(g);
        }
    }

    private void endClient(BluetoothGatt g) {
        phase = "";
        connecting = false;
        if (client == g) client = null;
        try { g.disconnect(); } catch (Exception ignored) {}
        try { g.close(); } catch (Exception ignored) {}
    }

    // ---------- côté serveur : répondre aux voisins ----------

    private final BluetoothGattServerCallback serverCb = new BluetoothGattServerCallback() {
        @Override
        public void onMtuChanged(BluetoothDevice device, int mtu) {
            serverChunk = Math.max(20, Math.min(MAX_CHUNK, mtu - 3));
        }

        @Override
        public void onCharacteristicReadRequest(BluetoothDevice device, int requestId, int offset, BluetoothGattCharacteristic ch) {
            byte[] v;
            synchronized (RelayBle.this) { v = charValue; }
            // lecture à partir du décalage demandé (lecture longue du système)
            byte[] out = v;
            if (offset > 0) {
                out = (offset >= v.length) ? new byte[0] : java.util.Arrays.copyOfRange(v, offset, v.length);
            }
            try { server.sendResponse(device, requestId, BluetoothGatt.GATT_SUCCESS, offset, out); } catch (Exception ignored) {}
        }

        @Override
        public void onCharacteristicWriteRequest(BluetoothDevice device, int requestId, BluetoothGattCharacteristic ch,
                                                 boolean preparedWrite, boolean responseNeeded, int offset, byte[] value) {
            boolean ok;
            try { ok = handleFrame(value); } catch (Exception e) { ok = false; }
            if (responseNeeded && server != null) {
                try {
                    server.sendResponse(device, requestId, ok ? BluetoothGatt.GATT_SUCCESS : BluetoothGatt.GATT_FAILURE, 0, null);
                } catch (Exception ignored) {}
            }
        }
    };

    private synchronized boolean handleFrame(byte[] value) {
        if (value == null || value.length == 0) return false;
        char cmd = (char) value[0];
        if (cmd == 'A') {
            // même plafond que le client : un voisin ne peut pas remplir la mémoire sans fin
            if (inboxBuf.size() + value.length - 1 > MAX_TEXT) {
                inboxBuf.reset();
                return false;
            }
            inboxBuf.write(value, 1, value.length - 1);
            return true;
        }
        if (cmd == 'E') {
            final String text = new String(inboxBuf.toByteArray(), StandardCharsets.UTF_8);
            inboxBuf.reset();
            if (text.length() > 0) {
                main.post(new Runnable() {
                    @Override public void run() { listener.onPackets(text); }
                });
            }
            return true;
        }
        if (cmd == 'R') {
            inboxBuf.reset();   // un lot entrant sans fin ('E' manquant) est abandonné
            String s = new String(value, 1, value.length - 1, StandardCharsets.US_ASCII).trim();
            int off;
            try { off = Integer.parseInt(s); } catch (Exception e) { off = 0; }
            byte[] src = outboxBytes;
            if (off < 0 || off > src.length) off = Math.max(0, src.length);
            int end = Math.min(src.length, off + serverChunk);
            byte[] slice = new byte[Math.max(0, end - off)];
            System.arraycopy(src, off, slice, 0, slice.length);
            charValue = slice;
            return true;
        }
        return false;
    }
}
