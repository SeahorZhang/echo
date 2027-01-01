package com.echo.phone;

import android.app.Activity;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.BaseAdapter;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ListView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Echo 手机端（Android）：
 *  - 通过 UDP 53622 监听电脑端广播的 echo-host 自动发现电脑，也支持手动输入 IP 连接
 *  - 连接电脑端 TCP 53621，发送 hello（设备信息 + 真实已安装应用列表）
 *  - 响应电脑端的 cast-request 并回报 cast-started / cast-stopped
 *  - 周期发送 ping 与 status（电量 / 分辨率 / 帧率 / 延迟）
 */
public class MainActivity extends Activity {

    private static final int DESKTOP_TCP_PORT = 53621;
    private static final int PHONE_LISTEN_PORT = 53620;
    private static final int DISCOVERY_UDP_PORT = 53622;
    private static final int DESKTOP_WEB_PORT = 53623;
    private static final int ACCENT = 0xFF5B5BD6;
    private static final int TEXT = 0xFF16181D;
    private static final int MUTED = 0xFF6B7382;
    private static final int CANVAS = 0xFFF5F6F8;
    private static final int LINE = 0xFFE3E6EC;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object sendLock = new Object();
    private final Set<String> casting = Collections.synchronizedSet(new HashSet<String>());

    private String deviceId;
    private String deviceName;
    private String deviceOs;
    private String resolution;
    // 当前安装的 App 版本号（取自 AndroidManifest versionName），用于界面展示与检查更新
    private String appVersion = "";

    private volatile boolean running = true;
    private volatile List<AppEntry> installedApps = new ArrayList<AppEntry>();
    private volatile Socket socketRef;
    private volatile DatagramSocket udpRef;
    private volatile ServerSocket phoneServerRef;
    private volatile BufferedWriter writer;
    private volatile String connectedHost;
    private volatile int connectedPort;
    private volatile long lastConnectAttempt;
    private volatile String desktopName = "";
    private volatile int latencyMs = -1;

    private TextView statusText;
    private TextView detailText;
    private TextView castingText;
    private TextView updateText;
    private TextView appsTitle;
    private EditText ipInput;
    private AppAdapter adapter;
    // 有新版本时可点击的 APK 下载地址
    private volatile String updateUrl = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);

        String androidId = Settings.Secure.getString(getContentResolver(), Settings.Secure.ANDROID_ID);
        if (TextUtils.isEmpty(androidId)) {
            androidId = "unknown";
        }
        deviceId = "android-" + androidId;
        deviceName = TextUtils.isEmpty(Build.MODEL) ? "Android 手机" : Build.MODEL.replace('_', ' ');
        deviceOs = "Android " + Build.VERSION.RELEASE;

        try {
            PackageInfo packageInfo = getPackageManager().getPackageInfo(getPackageName(), 0);
            appVersion = TextUtils.isEmpty(packageInfo.versionName) ? "" : packageInfo.versionName;
        } catch (Exception e) {
            appVersion = "";
        }

        DisplayMetrics metrics = new DisplayMetrics();
        getWindowManager().getDefaultDisplay().getRealMetrics(metrics);
        resolution = metrics.widthPixels + " × " + metrics.heightPixels;

        setContentView(buildContentView());

        // 监听 53620：电脑端可通过「局域网发现 / 手动输入 IP / 最近投屏重新投屏」主动连入
        startPhoneServer();

        new Thread(new Runnable() {
            @Override
            public void run() {
                final List<AppEntry> apps = loadInstalledApps();
                installedApps = apps;
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        adapter.setItems(apps);
                        appsTitle.setText("手机上的 App（" + apps.size() + "）");
                    }
                });
                // 已连接时同步一次应用列表（避免 hello 发出时应用尚未加载完成）
                if (socketRef != null) {
                    sendApps();
                }
                startUdpDiscovery();
            }
        }).start();
    }

    // ---------------------------------------------------------------- UI

    private int dp(int value) {
        return (int) TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics());
    }

    /** 圆角背景（可选描边） */
    private android.graphics.drawable.GradientDrawable rounded(int fill, int radiusDp, int stroke) {
        android.graphics.drawable.GradientDrawable drawable = new android.graphics.drawable.GradientDrawable();
        drawable.setShape(android.graphics.drawable.GradientDrawable.RECTANGLE);
        drawable.setColor(fill);
        drawable.setCornerRadius(dp(radiusDp));
        if (stroke != 0) {
            drawable.setStroke(dp(1), stroke);
        }
        return drawable;
    }

    private View buildContentView() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(CANVAS);
        root.setPadding(dp(16), dp(18), dp(16), dp(12));

        // 标题
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        TextView logo = new TextView(this);
        logo.setText("E");
        logo.setTextColor(Color.WHITE);
        logo.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        logo.setGravity(Gravity.CENTER);
        logo.setBackground(rounded(ACCENT, 10, 0));
        header.addView(logo, new LinearLayout.LayoutParams(dp(36), dp(36)));

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.setPadding(dp(10), 0, 0, 0);
        TextView appName = new TextView(this);
        appName.setText("Echo 手机端");
        appName.setTextColor(TEXT);
        appName.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
        appName.getPaint().setFakeBoldText(true);
        TextView appSub = new TextView(this);
        appSub.setText(TextUtils.isEmpty(appVersion)
                ? "将手机上的 App 列表同步到电脑"
                : "v" + appVersion + " · 将手机上的 App 列表同步到电脑");
        appSub.setTextColor(MUTED);
        appSub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        titles.addView(appName);
        titles.addView(appSub);
        header.addView(titles, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        // 升级按钮：向电脑端查询最新 APK 版本，有新版本时直接打开下载
        Button upgradeButton = new Button(this);
        upgradeButton.setText("升级");
        upgradeButton.setTextColor(Color.WHITE);
        upgradeButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        upgradeButton.setAllCaps(false);
        upgradeButton.setBackground(rounded(ACCENT, 10, 0));
        upgradeButton.setPadding(dp(14), dp(6), dp(14), dp(6));
        upgradeButton.setMinWidth(0);
        upgradeButton.setMinimumWidth(0);
        upgradeButton.setMinHeight(0);
        upgradeButton.setMinimumHeight(0);
        upgradeButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                checkForUpgrade();
            }
        });
        LinearLayout.LayoutParams upgradeParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        upgradeParams.leftMargin = dp(8);
        header.addView(upgradeButton, upgradeParams);
        root.addView(header);

        // 状态卡片
        LinearLayout statusCard = new LinearLayout(this);
        statusCard.setOrientation(LinearLayout.VERTICAL);
        statusCard.setBackground(rounded(Color.WHITE, 14, LINE));
        statusCard.setPadding(dp(14), dp(12), dp(14), dp(12));
        LinearLayout.LayoutParams cardParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cardParams.topMargin = dp(14);

        statusText = new TextView(this);
        statusText.setText("正在搜索电脑…");
        statusText.setTextColor(TEXT);
        statusText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        statusText.getPaint().setFakeBoldText(true);
        statusCard.addView(statusText);

        detailText = new TextView(this);
        detailText.setText(deviceName + " · " + deviceOs);
        detailText.setTextColor(MUTED);
        detailText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        detailText.setPadding(0, dp(4), 0, 0);
        statusCard.addView(detailText);

        castingText = new TextView(this);
        castingText.setText("电脑端还没有选择要投屏的 App");
        castingText.setTextColor(ACCENT);
        castingText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        castingText.setPadding(0, dp(8), 0, 0);
        statusCard.addView(castingText);

        // 新版本提示：电脑端携带的 APK 版本比当前安装的新时显示，点击下载
        updateText = new TextView(this);
        updateText.setTextColor(ACCENT);
        updateText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        updateText.getPaint().setFakeBoldText(true);
        updateText.setPadding(0, dp(8), 0, 0);
        updateText.setVisibility(View.GONE);
        updateText.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String url = updateUrl;
                if (!TextUtils.isEmpty(url)) {
                    openDownload(url);
                }
            }
        });
        statusCard.addView(updateText);
        root.addView(statusCard, cardParams);

        // 手动连接
        LinearLayout connectRow = new LinearLayout(this);
        connectRow.setOrientation(LinearLayout.HORIZONTAL);
        connectRow.setGravity(Gravity.CENTER_VERTICAL);
        LinearLayout.LayoutParams rowParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rowParams.topMargin = dp(10);

        ipInput = new EditText(this);
        ipInput.setHint("手动输入电脑 IP，如 192.168.1.10");
        ipInput.setHintTextColor(0xFF9AA1AE);
        ipInput.setTextColor(TEXT);
        ipInput.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        ipInput.setSingleLine(true);
        ipInput.setBackground(rounded(Color.WHITE, 10, LINE));
        ipInput.setPadding(dp(10), dp(8), dp(10), dp(8));
        connectRow.addView(ipInput, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        Button connectButton = new Button(this);
        connectButton.setText("连接");
        connectButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        connectButton.setAllCaps(false);
        LinearLayout.LayoutParams btnParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        btnParams.leftMargin = dp(8);
        connectButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String ip = ipInput.getText().toString().trim();
                if (TextUtils.isEmpty(ip)) {
                    Toast.makeText(MainActivity.this, "请输入电脑 IP 地址", Toast.LENGTH_SHORT).show();
                    return;
                }
                connectTo(ip, DESKTOP_TCP_PORT, false);
            }
        });
        connectRow.addView(connectButton, btnParams);
        root.addView(connectRow, rowParams);

        // App 列表标题
        appsTitle = new TextView(this);
        appsTitle.setText("手机上的 App（加载中…）");
        appsTitle.setTextColor(MUTED);
        appsTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        appsTitle.setPadding(dp(2), dp(14), 0, dp(6));
        root.addView(appsTitle);

        // App 列表
        ListView listView = new ListView(this);
        listView.setDivider(null);
        listView.setDividerHeight(dp(8));
        listView.setClipToPadding(false);
        adapter = new AppAdapter();
        listView.setAdapter(adapter);
        root.addView(listView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        return root;
    }

    // ---------------------------------------------------------------- 已安装应用

    static class AppEntry {
        String label;
        String pkg;
        Drawable drawable;
        // 应用图标的 PNG data URL（随 hello / apps 上报给电脑端显示）
        String iconData;
    }

    /** 将应用图标绘制为 72×72 PNG 并编码为 data URL */
    private String drawableToDataUrl(Drawable drawable) {
        if (drawable == null) {
            return null;
        }
        try {
            int size = 72;
            Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(bitmap);
            drawable.setBounds(0, 0, size, size);
            drawable.draw(canvas);
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            bitmap.compress(Bitmap.CompressFormat.PNG, 100, output);
            bitmap.recycle();
            return "data:image/png;base64," + Base64.encodeToString(output.toByteArray(), Base64.NO_WRAP);
        } catch (Exception e) {
            return null;
        }
    }

    private List<AppEntry> loadInstalledApps() {
        PackageManager pm = getPackageManager();
        Intent intent = new Intent(Intent.ACTION_MAIN, null);
        intent.addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> resolved = pm.queryIntentActivities(intent, 0);
        List<AppEntry> result = new ArrayList<AppEntry>();
        Set<String> seen = new HashSet<String>();
        String self = getPackageName();
        for (ResolveInfo info : resolved) {
            if (info.activityInfo == null) {
                continue;
            }
            String pkg = info.activityInfo.packageName;
            if (self.equals(pkg) || seen.contains(pkg)) {
                continue;
            }
            seen.add(pkg);
            AppEntry entry = new AppEntry();
            entry.pkg = pkg;
            CharSequence label = info.loadLabel(pm);
            entry.label = TextUtils.isEmpty(label) ? pkg : label.toString().trim();
            try {
                entry.drawable = info.loadIcon(pm);
                entry.iconData = drawableToDataUrl(entry.drawable);
            } catch (Exception ignored) {
                entry.drawable = null;
                entry.iconData = null;
            }
            result.add(entry);
        }
        Collections.sort(result, new Comparator<AppEntry>() {
            @Override
            public int compare(AppEntry a, AppEntry b) {
                return a.label.compareToIgnoreCase(b.label);
            }
        });
        return result;
    }

    class AppAdapter extends BaseAdapter {
        private List<AppEntry> items = new ArrayList<AppEntry>();

        void setItems(List<AppEntry> next) {
            items = next;
            notifyDataSetChanged();
        }

        void refreshCasting() {
            notifyDataSetChanged();
        }

        @Override
        public int getCount() {
            return items.size();
        }

        @Override
        public Object getItem(int position) {
            return items.get(position);
        }

        @Override
        public long getItemId(int position) {
            return position;
        }

        @Override
        public View getView(int position, View convertView, ViewGroup parent) {
            AppEntry entry = items.get(position);
            LinearLayout row = new LinearLayout(MainActivity.this);
            row.setOrientation(LinearLayout.HORIZONTAL);
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setBackground(rounded(Color.WHITE, 12, LINE));
            row.setPadding(dp(12), dp(9), dp(12), dp(9));

            ImageView icon = new ImageView(MainActivity.this);
            if (entry.drawable != null) {
                icon.setImageDrawable(entry.drawable);
            }
            row.addView(icon, new LinearLayout.LayoutParams(dp(36), dp(36)));

            LinearLayout texts = new LinearLayout(MainActivity.this);
            texts.setOrientation(LinearLayout.VERTICAL);
            texts.setPadding(dp(10), 0, 0, 0);
            TextView label = new TextView(MainActivity.this);
            label.setText(entry.label);
            label.setTextColor(TEXT);
            label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            label.setSingleLine(true);
            TextView pkg = new TextView(MainActivity.this);
            pkg.setText(entry.pkg);
            pkg.setTextColor(MUTED);
            pkg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
            pkg.setSingleLine(true);
            texts.addView(label);
            texts.addView(pkg);
            row.addView(texts, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            if (casting.contains(entry.pkg)) {
                TextView badge = new TextView(MainActivity.this);
                badge.setText("电脑正在投屏");
                badge.setTextColor(ACCENT);
                badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
                badge.getPaint().setFakeBoldText(true);
                row.addView(badge);
            }
            return row;
        }
    }

    // ---------------------------------------------------------------- 网络

    private void startUdpDiscovery() {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    DatagramSocket udp = new DatagramSocket(null);
                    udp.setReuseAddress(true);
                    udp.setBroadcast(true);
                    udp.bind(new InetSocketAddress(DISCOVERY_UDP_PORT));
                    udpRef = udp;
                    byte[] buffer = new byte[2048];
                    while (running) {
                        DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                        udp.receive(packet);
                        String text = new String(packet.getData(), 0, packet.getLength(), StandardCharsets.UTF_8).trim();
                        try {
                            JSONObject message = new JSONObject(text);
                            if ("echo-host".equals(message.optString("type"))) {
                                String host = message.optString("host");
                                int port = message.optInt("port", DESKTOP_TCP_PORT);
                                if (!TextUtils.isEmpty(host)) {
                                    connectTo(host, port, true);
                                }
                            }
                        } catch (Exception ignored) {
                            // 忽略非本协议广播
                        }
                    }
                } catch (Exception e) {
                    postStatus("局域网自动发现不可用，请手动输入电脑 IP");
                }
            }
        }).start();
    }

    /** 监听 53620：接受电脑端主动连入（手动 IP / 重新投屏），复用同一套协议处理 */
    private void startPhoneServer() {
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    ServerSocket server = new ServerSocket();
                    server.setReuseAddress(true);
                    server.bind(new InetSocketAddress(PHONE_LISTEN_PORT));
                    phoneServerRef = server;
                    while (running) {
                        final Socket socket = server.accept();
                        socket.setTcpNoDelay(true);
                        final String remote = socket.getInetAddress() == null
                                ? ""
                                : socket.getInetAddress().getHostAddress();
                        new Thread(new Runnable() {
                            @Override
                            public void run() {
                                synchronized (MainActivity.this) {
                                    // 电脑主动连入时替换旧会话，保证手动连接 / 重新投屏始终生效
                                    closeSocket();
                                    socketRef = socket;
                                    connectedHost = remote;
                                    connectedPort = PHONE_LISTEN_PORT;
                                    try {
                                        writer = new BufferedWriter(new OutputStreamWriter(
                                                socket.getOutputStream(), StandardCharsets.UTF_8));
                                    } catch (Exception e) {
                                        closeSocket();
                                        return;
                                    }
                                }
                                runSession(socket);
                            }
                        }).start();
                    }
                } catch (Exception e) {
                    // 端口不可用时仅保留主动连接模式
                }
            }
        }).start();
    }

    private void connectTo(final String host, final int port, final boolean auto) {
        synchronized (this) {
            Socket current = socketRef;
            if (current != null && !current.isClosed() && host.equals(connectedHost) && port == connectedPort) {
                return;
            }
            long now = System.currentTimeMillis();
            if (auto && now - lastConnectAttempt < 2500) {
                return;
            }
            lastConnectAttempt = now;
            closeSocket();
        }
        postStatus("正在连接 " + host + ":" + port + "…");

        new Thread(new Runnable() {
            @Override
            public void run() {
                Socket socket = new Socket();
                try {
                    socket.connect(new InetSocketAddress(host, port), 4000);
                    socket.setTcpNoDelay(true);
                    synchronized (MainActivity.this) {
                        socketRef = socket;
                        connectedHost = host;
                        connectedPort = port;
                        writer = new BufferedWriter(new OutputStreamWriter(socket.getOutputStream(), StandardCharsets.UTF_8));
                    }
                } catch (Exception e) {
                    // 连接失败或断开，继续等待局域网发现
                    try {
                        socket.close();
                    } catch (Exception ignored) {
                    }
                    postStatus("未连接，正在搜索电脑…");
                    return;
                }
                runSession(socket);
            }
        }).start();
    }

    /** 会话主循环：握手、心跳、读取消息；连接断开时清理状态（主动 / 被动连接共用） */
    private void runSession(final Socket socket) {
        try {
            postStatus("已连接，正在握手…");
            sendHello();
            startHeartbeat(socket);

            BufferedReader reader = new BufferedReader(new InputStreamReader(socket.getInputStream(), StandardCharsets.UTF_8));
            String line;
            while (running && (line = reader.readLine()) != null) {
                line = line.trim();
                if (line.isEmpty()) {
                    continue;
                }
                try {
                    handleMessage(new JSONObject(line));
                } catch (Exception ignored) {
                    // 忽略无法解析的消息
                }
            }
        } catch (Exception e) {
            // 连接失败或断开
        } finally {
            synchronized (MainActivity.this) {
                if (socketRef == socket) {
                    closeSocket();
                    casting.clear();
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            adapter.refreshCasting();
                            renderCasting();
                        }
                    });
                    postStatus("未连接，正在搜索电脑…");
                }
            }
        }
    }

    private void closeSocket() {
        synchronized (sendLock) {
            if (writer != null) {
                try {
                    writer.close();
                } catch (Exception ignored) {
                }
                writer = null;
            }
        }
        Socket current = socketRef;
        socketRef = null;
        if (current != null) {
            try {
                current.close();
            } catch (Exception ignored) {
            }
        }
    }

    private void send(JSONObject message) {
        synchronized (sendLock) {
            if (writer == null) {
                return;
            }
            try {
                writer.write(message.toString());
                writer.write('\n');
                writer.flush();
            } catch (Exception ignored) {
            }
        }
    }

    private void sendHello() {
        try {
            JSONObject hello = new JSONObject();
            hello.put("type", "hello");
            JSONObject device = new JSONObject();
            device.put("id", deviceId);
            device.put("name", deviceName);
            device.put("os", deviceOs);
            device.put("platform", "android");
            device.put("connection", "wifi");
            hello.put("device", device);
            hello.put("apps", buildAppsJson());
            hello.put("battery", readBattery());
            hello.put("resolution", resolution);
            hello.put("fps", 60);
            send(hello);
        } catch (Exception ignored) {
        }
    }

    private void sendApps() {
        try {
            JSONObject message = new JSONObject();
            message.put("type", "apps");
            message.put("apps", buildAppsJson());
            send(message);
        } catch (Exception ignored) {
        }
    }

    private JSONArray buildAppsJson() {
        JSONArray array = new JSONArray();
        for (AppEntry app : installedApps) {
            try {
                JSONObject item = new JSONObject();
                item.put("id", app.pkg);
                item.put("name", app.label);
                if (app.iconData != null) {
                    item.put("icon", app.iconData);
                }
                array.put(item);
            } catch (Exception ignored) {
            }
        }
        return array;
    }

    private void sendStatus() {
        try {
            JSONObject status = new JSONObject();
            status.put("type", "status");
            status.put("battery", readBattery());
            status.put("resolution", resolution);
            status.put("fps", 60);
            status.put("latency", latencyMs < 0 ? JSONObject.NULL : latencyMs + " ms");
            send(status);
        } catch (Exception ignored) {
        }
    }

    private void startHeartbeat(final Socket socket) {
        new Thread(new Runnable() {
            @Override
            public void run() {
                while (running && socketRef == socket && !socket.isClosed()) {
                    try {
                        JSONObject ping = new JSONObject();
                        ping.put("type", "ping");
                        ping.put("t", System.currentTimeMillis());
                        send(ping);
                        sendStatus();
                        Thread.sleep(5000);
                    } catch (InterruptedException e) {
                        break;
                    } catch (Exception ignored) {
                    }
                }
            }
        }).start();
    }

    private void handleMessage(JSONObject message) throws Exception {
        String type = message.optString("type");
        if ("welcome".equals(type)) {
            JSONObject desktop = message.optJSONObject("desktop");
            if (desktop != null) {
                desktopName = desktop.optString("name", "Echo") + " v" + desktop.optString("version", "");
            } else {
                desktopName = "Echo";
            }
            postStatus("已连接 " + desktopName);
            checkUpdate(message.optString("apkVersion", ""));
        } else if ("cast-request".equals(type)) {
            final String appId = message.optString("appId");
            final boolean active = message.optBoolean("active");
            if (!TextUtils.isEmpty(appId)) {
                if (active) {
                    casting.add(appId);
                } else {
                    casting.remove(appId);
                }
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        adapter.refreshCasting();
                        renderCasting();
                    }
                });
                final String replyType = active ? "cast-started" : "cast-stopped";
                final Socket socket = socketRef;
                mainHandler.postDelayed(new Runnable() {
                    @Override
                    public void run() {
                        try {
                            JSONObject reply = new JSONObject();
                            reply.put("type", replyType);
                            reply.put("appId", appId);
                            if (socket != null && socket == socketRef) {
                                send(reply);
                            }
                        } catch (Exception ignored) {
                        }
                    }
                }, 250);
            }
        } else if ("pong".equals(type)) {
            long t = message.optLong("t", 0);
            if (t > 0) {
                latencyMs = (int) Math.max(0, System.currentTimeMillis() - t);
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        renderDetail();
                    }
                });
            }
        }
    }

    /** 比较版本号（x.y.z）：a > b 返回正数，相等返回 0，a < b 返回负数 */
    static int compareVersion(String a, String b) {
        String[] left = (a == null ? "" : a).split("\\.");
        String[] right = (b == null ? "" : b).split("\\.");
        int length = Math.max(left.length, right.length);
        for (int i = 0; i < length; i += 1) {
            int x = parseVersionPart(i < left.length ? left[i] : "0");
            int y = parseVersionPart(i < right.length ? right[i] : "0");
            if (x != y) {
                return x > y ? 1 : -1;
            }
        }
        return 0;
    }

    private static int parseVersionPart(String part) {
        try {
            return Integer.parseInt(part.trim());
        } catch (Exception e) {
            return 0;
        }
    }

    /** 电脑端携带的 APK 版本更新时，在状态卡片提示并支持点击下载 */
    private void checkUpdate(final String remoteVersion) {
        if (TextUtils.isEmpty(remoteVersion)
                || TextUtils.isEmpty(appVersion)
                || compareVersion(remoteVersion, appVersion) <= 0) {
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    updateUrl = "";
                    updateText.setVisibility(View.GONE);
                }
            });
            return;
        }
        final String host = connectedHost;
        if (TextUtils.isEmpty(host)) {
            return;
        }
        final String url = "http://" + host + ":" + DESKTOP_WEB_PORT + "/app.apk";
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                updateUrl = url;
                updateText.setText("发现新版本 v" + remoteVersion + "（当前 v" + appVersion + "），点击下载更新");
                updateText.setVisibility(View.VISIBLE);
            }
        });
    }

    /** 手动检查升级：向电脑端 /api/info 查询最新 APK 版本，有新版本则打开下载 */
    private void checkForUpgrade() {
        final String host = connectedHost;
        if (TextUtils.isEmpty(host)) {
            Toast.makeText(this, "请先连接电脑后再升级", Toast.LENGTH_SHORT).show();
            return;
        }
        Toast.makeText(this, "正在检查更新…", Toast.LENGTH_SHORT).show();
        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection connection = null;
                try {
                    URL url = new URL("http://" + host + ":" + DESKTOP_WEB_PORT + "/api/info");
                    connection = (HttpURLConnection) url.openConnection();
                    connection.setConnectTimeout(3000);
                    connection.setReadTimeout(3000);
                    connection.setRequestMethod("GET");
                    int code = connection.getResponseCode();
                    if (code != 200) {
                        throw new IOException("HTTP " + code);
                    }
                    BufferedReader reader = new BufferedReader(
                            new InputStreamReader(connection.getInputStream(), StandardCharsets.UTF_8));
                    StringBuilder body = new StringBuilder();
                    String line;
                    while ((line = reader.readLine()) != null) {
                        body.append(line);
                    }
                    reader.close();
                    JSONObject info = new JSONObject(body.toString());
                    final String remoteVersion = info.optString("apkVersion", "");
                    if (TextUtils.isEmpty(remoteVersion)
                            || TextUtils.isEmpty(appVersion)
                            || compareVersion(remoteVersion, appVersion) <= 0) {
                        mainHandler.post(new Runnable() {
                            @Override
                            public void run() {
                                Toast.makeText(MainActivity.this,
                                        "当前已是最新版本 v" + appVersion, Toast.LENGTH_SHORT).show();
                            }
                        });
                        return;
                    }
                    final String downloadUrl = "http://" + host + ":" + DESKTOP_WEB_PORT + "/app.apk";
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            updateUrl = downloadUrl;
                            updateText.setText("发现新版本 v" + remoteVersion
                                    + "（当前 v" + appVersion + "），点击下载更新");
                            updateText.setVisibility(View.VISIBLE);
                            Toast.makeText(MainActivity.this,
                                    "发现新版本 v" + remoteVersion + "，开始下载安装包", Toast.LENGTH_LONG).show();
                            openDownload(downloadUrl);
                        }
                    });
                } catch (Exception e) {
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            Toast.makeText(MainActivity.this,
                                    "检查更新失败，请确认电脑端已启动并保持连接", Toast.LENGTH_LONG).show();
                        }
                    });
                } finally {
                    if (connection != null) {
                        connection.disconnect();
                    }
                }
            }
        }).start();
    }

    /** 用系统浏览器打开 APK 下载地址（桌面端 /app.apk 以带版本号文件名下载） */
    private void openDownload(String url) {
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
        } catch (Exception e) {
            Toast.makeText(this, "无法打开下载链接：" + url, Toast.LENGTH_LONG).show();
        }
    }

    private int readBattery() {
        int level = 0;
        try {
            Intent intent = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (intent != null) {
                int rawLevel = intent.getIntExtra(BatteryManager.EXTRA_LEVEL, -1);
                int scale = intent.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
                if (rawLevel >= 0 && scale > 0) {
                    level = Math.round(rawLevel * 100f / scale);
                }
            }
        } catch (Exception ignored) {
            // 继续走 BatteryManager 兜底
        }
        if (level > 0) {
            return level;
        }
        // 部分设备 sticky BATTERY_CHANGED 广播不可用或返回 0，改用 BatteryManager 电量属性兜底
        try {
            BatteryManager manager = (BatteryManager) getSystemService(BATTERY_SERVICE);
            if (manager != null) {
                int capacity = manager.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY);
                if (capacity > 0 && capacity <= 100) {
                    return capacity;
                }
            }
        } catch (Exception ignored) {
            // 兜底同样失败时返回已读取到的值（0）
        }
        return level;
    }

    // ---------------------------------------------------------------- 状态展示

    private void postStatus(final String text) {
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                statusText.setText(text);
                renderDetail();
            }
        });
    }

    private void renderDetail() {
        String suffix = latencyMs >= 0 ? " · 延迟 " + latencyMs + " ms" : "";
        detailText.setText(deviceName + " · " + deviceOs + suffix);
    }

    private void renderCasting() {
        List<String> names = new ArrayList<String>();
        for (AppEntry app : installedApps) {
            if (casting.contains(app.pkg)) {
                names.add(app.label);
            }
        }
        if (names.isEmpty()) {
            castingText.setText("电脑端还没有选择要投屏的 App");
            return;
        }
        StringBuilder builder = new StringBuilder("电脑正在投屏：");
        for (int i = 0; i < names.size(); i += 1) {
            if (i > 0) {
                builder.append("、");
            }
            builder.append(names.get(i));
        }
        castingText.setText(builder.toString());
    }

    @Override
    protected void onDestroy() {
        running = false;
        closeSocket();
        if (udpRef != null) {
            try {
                udpRef.close();
            } catch (Exception ignored) {
            }
        }
        if (phoneServerRef != null) {
            try {
                phoneServerRef.close();
            } catch (Exception ignored) {
            }
        }
        super.onDestroy();
    }
}
