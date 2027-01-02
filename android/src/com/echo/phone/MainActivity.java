package com.echo.phone;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.database.ContentObserver;
import android.content.SharedPreferences;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.drawable.Drawable;
import android.net.Uri;
import android.net.wifi.WifiManager;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.DisplayCutout;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.BufferedWriter;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.lang.reflect.Method;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.cert.CertificateEncodingException;
import java.security.cert.CertificateException;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;

/**
 * Echo 手机端（Android）：
 *  - 通过 UDP 53622 监听电脑端广播的 echo-host 自动发现电脑并连接；首次连接由电脑端确认配对
 *  - 连接电脑端 TCP 53621，发送 hello（设备信息 + 真实已安装应用列表）
 *  - 响应电脑端的 cast-request 并回报 cast-started / cast-stopped
 *  - 周期发送 ping 与 status（电量 / 分辨率，并响应电脑端 ping）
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
    private static final int SOFT_ACCENT = 0xFFF0F1FF;
    private static final int WARNING = 0xFFB45309;
    private static final int SUCCESS = 0xFF15803D;
    private static final int SOFT_WARNING = 0xFFFFF7E6;
    private static final int SOFT_SUCCESS = 0xFFECFDF5;
    private static final String ACTION_WIRELESS_DEBUGGING_SETTINGS =
            "android.settings.WIRELESS_DEBUGGING_SETTINGS";
    // 无线调试 / 开发者选项读取结果：Android 17+ 对普通应用把相关开关脱敏为 0，需要用三态避免误判为关闭
    private static final int SETTING_STATE_OFF = 0;
    private static final int SETTING_STATE_ON = 1;
    private static final int SETTING_STATE_UNKNOWN = -1;
    private static final int ANDROID_17_API_LEVEL = 37;
    private static final int DOT_CONNECTED = 0xFF22C55E;
    private static final int DOT_ATTENTION = 0xFFF59E0B;
    private static final int DOT_IDLE = 0xFF94A3B8;
    private static final String PREFS_NAME = "echo_pairing";
    private static final String PREF_TOKEN = "session_token";
    private static final String TLS_STORE_PASSWORD = "echo-tls";
    private static final int ICON_BATCH_COUNT = 20;
    private static final int ICON_BATCH_BYTES = 200 * 1024;
    private static final int STORAGE_CHUNK_SIZE = 256 * 1024;
    private static final int STORAGE_MKDIR_REQUEST = 4201;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object sendLock = new Object();
    private final Object storageLock = new Object();
    private final Set<String> casting = Collections.synchronizedSet(new HashSet<String>());
    private final Map<String, UploadTask> uploadTasks = new HashMap<String, UploadTask>();
    private final Map<String, DownloadTask> downloadTasks = new HashMap<String, DownloadTask>();

    private String deviceId;
    private String deviceName;
    // 原始认证机型代码（如 2509FPN0BC），与市场名分别上报，供电脑端匹配 ADB 设备
    private String deviceModel;
    private String deviceOs;
    private String resolution;
    // 当前安装的 App 版本号（取自 AndroidManifest versionName），用于界面展示
    private String appVersion = "";
    // 配对成功后桌面端签发的会话令牌（持久化在 SharedPreferences，后续连接免确认）
    private String sessionToken = "";
    // 电脑端拒绝了连接请求：暂停自动重连，等待用户点击「重新连接」
    private volatile boolean pairRejected = false;
    // 用户在手机上手动点击「重新连接」：下一次 hello 携带 manual=true，解除电脑端的主动断开抑制
    private volatile boolean manualReconnect = false;
    // 电脑端用户主动断开连接：同样暂停自动重连，直到用户点击「重新连接」或在电脑端重新发起连接
    private volatile boolean desktopDisconnected = false;

    private volatile boolean running = true;
    private volatile List<AppEntry> installedApps = new ArrayList<AppEntry>();
    private volatile Socket socketRef;
    private volatile DatagramSocket udpRef;
    private volatile SSLServerSocket phoneServerRef;
    private volatile BufferedWriter writer;
    private volatile String connectedHost;
    private volatile int connectedPort;
    private volatile long lastConnectAttempt;
    private volatile String desktopName = "";
    private volatile SSLContext sslContext;
    private volatile WifiManager.MulticastLock multicastLock;
    // 最近一次连接目标与重连退避状态
    private volatile String lastHost = "";
    private volatile int lastPort = DESKTOP_TCP_PORT;
    // 局域网发现的电脑地址（等待用户点击「连接电脑」后才发起连接）
    private volatile String discoveredHost = "";
    private volatile int discoveredPort = DESKTOP_TCP_PORT;
    private volatile int reconnectAttempt = 0;
    private volatile Runnable pendingReconnect;
    // 是否已完成握手（已连接时隐藏手机端「重新连接」按钮，避免误触断开正常连接）
    private volatile boolean connected = false;
    // 是否曾成功连接过电脑（用于区分「首次搜索电脑」与「电脑端断开后等待重连」的文案）
    private volatile boolean hasConnected = false;
    private Button retryButton;
    private Button disconnectButton;
    private Button wirelessSettingsButton;
    private LinearLayout wirelessCard;
    private TextView wirelessTitle;
    private TextView wirelessHint;
    private volatile int developerOptionsState = SETTING_STATE_UNKNOWN;
    private volatile int wirelessDebuggingState = SETTING_STATE_UNKNOWN;
    private volatile boolean developerOptionsEnabled = false;
    private volatile boolean wirelessDebuggingEnabled = false;
    private ContentObserver wirelessSettingsObserver;
    private LinearLayout updateCard;
    private TextView updateTitle;
    private TextView updateHint;
    // 电脑端 welcome 携带的手机端 APK 版本：无 ADB 连接时也据此提示新版本
    private volatile String availableApkVersion = "";

    private TextView statusText;
    private View statusDot;
    private TextView detailText;
    private TextView castingText;
    private LinearLayout rootView;
    // 旋转 / 重建界面时保留的界面状态
    private String statusValue = "正在搜索电脑…";

    // 监听安装 / 卸载 / 更新广播：应用列表实时同步，无需重开 App
    private final BroadcastReceiver packageChangeReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            String action = intent == null ? null : intent.getAction();
            if (Intent.ACTION_PACKAGE_REMOVED.equals(action)
                    && intent.getBooleanExtra(Intent.EXTRA_REPLACING, false)) {
                // 覆盖安装会先发 REMOVED(EXTRA_REPLACING=true) 再发 ADDED/REPLACED，跳过中间态避免重复刷新
                return;
            }
            if (Intent.ACTION_PACKAGE_ADDED.equals(action)
                    || Intent.ACTION_PACKAGE_REMOVED.equals(action)
                    || Intent.ACTION_PACKAGE_REPLACED.equals(action)) {
                scheduleAppsRefresh();
            }
        }
    };

    private final Runnable refreshAppsRunnable = new Runnable() {
        @Override
        public void run() {
            refreshInstalledApps();
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        setupSystemBars();

        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        sessionToken = prefs.getString(PREF_TOKEN, "");

        String androidId = Settings.Secure.getString(getContentResolver(), Settings.Secure.ANDROID_ID);
        if (TextUtils.isEmpty(androidId)) {
            androidId = "unknown";
        }
        deviceId = "android-" + androidId;
        deviceModel = TextUtils.isEmpty(Build.MODEL) ? readSystemProperty("ro.product.model") : Build.MODEL;
        if (TextUtils.isEmpty(deviceModel)) {
            deviceModel = "";
        }
        deviceName = resolveDeviceName();
        deviceOs = "Android " + Build.VERSION.RELEASE;

        try {
            PackageInfo packageInfo = getPackageManager().getPackageInfo(getPackageName(), 0);
            appVersion = TextUtils.isEmpty(packageInfo.versionName) ? "" : packageInfo.versionName;
        } catch (Exception e) {
            appVersion = "";
        }

        updateResolution();

        try {
            sslContext = buildSslContext();
        } catch (Exception e) {
            sslContext = null;
            postStatus("TLS 初始化失败，无法建立安全连接");
        }

        setContentView(buildContentView());

        // 请求通知权限（Android 13+），用于显示连接保活前台服务通知
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
            try {
                requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, 100);
            } catch (Exception ignored) {
            }
        }
        // 启动前台服务 + WifiLock：切到其他 App（如 scrcpy 投屏画面）或息屏时保持连接不断开
        startKeepAliveService();

        // 监听 53620：电脑端可通过「局域网发现 / 最近投屏重新投屏」主动连入
        startPhoneServer();

        // 监听应用安装 / 卸载 / 更新广播，实时重新读取应用列表并同步到电脑端
        try {
            IntentFilter packageFilter = new IntentFilter();
            packageFilter.addAction(Intent.ACTION_PACKAGE_ADDED);
            packageFilter.addAction(Intent.ACTION_PACKAGE_REMOVED);
            packageFilter.addAction(Intent.ACTION_PACKAGE_REPLACED);
            packageFilter.addDataScheme("package");
            if (Build.VERSION.SDK_INT >= 33) {
                registerReceiver(packageChangeReceiver, packageFilter, Context.RECEIVER_EXPORTED);
            } else {
                registerReceiver(packageChangeReceiver, packageFilter);
            }
        } catch (Exception ignored) {
            // 注册失败不影响其他功能
        }

        new Thread(new Runnable() {
            @Override
            public void run() {
                final List<AppEntry> apps = loadInstalledApps();
                installedApps = apps;
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        renderCasting();
                    }
                });
                // 已连接时同步一次应用列表（避免 hello 发出时应用尚未加载完成）
                if (socketRef != null) {
                    sendApps();
                }
                startUdpDiscovery();
            }
        }).start();

        // 通过电脑端二维码（echoconnect://connect?host=...&port=...）冷启动时直接连接指定电脑
        handleConnectIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        // App 已在运行时再次扫码：使用新的连接地址重新连接
        handleConnectIntent(intent);
    }

    /** 解析电脑端二维码里的连接深链并连接目标电脑 */
    private void handleConnectIntent(Intent intent) {
        if (intent == null || !Intent.ACTION_VIEW.equals(intent.getAction())) {
            return;
        }
        Uri uri = intent.getData();
        String expectedScheme = "com.echo.phone.dev".equals(getPackageName())
                ? "echoconnect-dev"
                : "echoconnect";
        if (uri == null || !expectedScheme.equalsIgnoreCase(uri.getScheme())) {
            return;
        }
        String host = uri.getQueryParameter("host");
        if (TextUtils.isEmpty(host)) {
            return;
        }
        int port = DESKTOP_TCP_PORT;
        String portText = uri.getQueryParameter("port");
        if (!TextUtils.isEmpty(portText)) {
            try {
                port = Integer.parseInt(portText.trim());
            } catch (Exception ignored) {
                port = DESKTOP_TCP_PORT;
            }
        }
        if (port <= 0 || port > 65535) {
            port = DESKTOP_TCP_PORT;
        }
        // auto=1 表示电脑端通过 ADB 安装 / 拉起手机端触发的自动连接：
        // 桌面端会按已授权的无线调试设备自动信任，不需要再弹「允许这台手机连接？」确认框；
        // 扫码 / 用户主动打开网页唤起 App 没有 auto 标记，仍算手动重连，电脑端必须确认。
        boolean autoConnect = "1".equals(uri.getQueryParameter("auto"));
        pairRejected = false;
        desktopDisconnected = false;
        manualReconnect = !autoConnect;
        connectTo(host.trim(), port, false);
    }

    /** 防抖刷新应用列表（安装 / 卸载广播可能连续到达） */
    private void scheduleAppsRefresh() {
        mainHandler.removeCallbacks(refreshAppsRunnable);
        mainHandler.postDelayed(refreshAppsRunnable, 300);
    }

    /** 重新读取已安装应用：更新本机列表与标题，并在已连接时立即把最新应用列表同步到电脑端 */
    private void refreshInstalledApps() {
        new Thread(new Runnable() {
            @Override
            public void run() {
                final List<AppEntry> apps = loadInstalledApps();
                installedApps = apps;
                mainHandler.post(new Runnable() {
                    @Override
                    public void run() {
                        renderCasting();
                    }
                });
                if (socketRef != null) {
                    sendApps();
                }
            }
        }).start();
    }

    private void startKeepAliveService() {
        try {
            Intent intent = new Intent(this, EchoKeepAliveService.class);
            if (Build.VERSION.SDK_INT >= 26) {
                startForegroundService(intent);
            } else {
                startService(intent);
            }
        } catch (Exception ignored) {
            // 启动失败不影响局域网连接功能
        }
    }

    private void stopKeepAliveService() {
        try {
            stopService(new Intent(this, EchoKeepAliveService.class));
        } catch (Exception ignored) {
        }
    }

    /** 读取 Android 系统属性；小米等厂商通过 ro.product.marketname 提供上市中文机型名 */
    private static String readSystemProperty(String key) {
        try {
            Class<?> systemProperties = Class.forName("android.os.SystemProperties");
            Method get = systemProperties.getMethod("get", String.class, String.class);
            Object value = get.invoke(null, key, "");
            return value instanceof String ? ((String) value).trim() : "";
        } catch (Throwable ignored) {
            return "";
        }
    }

    /** 将厂商市场名称中的英文品牌前缀转成中文，例如 Xiaomi 17 Pro Max → 小米 17 Pro Max */
    private static String toChineseMarketName(String raw) {
        String name = raw == null ? "" : raw.trim().replace('_', ' ');
        if (TextUtils.isEmpty(name)) {
            return "";
        }
        if (name.equalsIgnoreCase("Xiaomi")) {
            return "小米";
        }
        if (name.regionMatches(true, 0, "Xiaomi ", 0, 7)) {
            return "小米" + name.substring(7);
        }
        if (name.equalsIgnoreCase("Redmi")) {
            return "红米";
        }
        if (name.regionMatches(true, 0, "Redmi ", 0, 6)) {
            return "红米" + name.substring(6);
        }
        return name;
    }

    /**
     * 解析用于展示和上报给电脑端的手机型号名称：
     * 优先读取 ro.product.marketname（如「Xiaomi 17 Pro Max」），
     * 没有时回退到 Build.MODEL（部分机型 Build.MODEL 只是 2509FPN0BC 这类认证型号）。
     */
    private static String resolveDeviceName() {
        String[] keys = {
                "ro.product.marketname",
                "ro.product.vendor.marketname",
                "ro.product.odm.marketname",
                "ro.product.system.marketname"
        };
        for (String key : keys) {
            String marketName = toChineseMarketName(readSystemProperty(key));
            if (!TextUtils.isEmpty(marketName)) {
                return marketName;
            }
        }
        String model = TextUtils.isEmpty(Build.MODEL) ? readSystemProperty("ro.product.model") : Build.MODEL;
        String fallback = toChineseMarketName(model);
        return TextUtils.isEmpty(fallback) ? "Android 手机" : fallback;
    }

    private void updateResolution() {
        DisplayMetrics metrics = new DisplayMetrics();
        getWindowManager().getDefaultDisplay().getRealMetrics(metrics);
        resolution = metrics.widthPixels + " × " + metrics.heightPixels;
    }

    /** 状态栏 / 导航栏配色与刘海屏（挖孔屏）适配：允许内容延伸至短边刘海区域，由 insets 补足内边距 */
    private void setupSystemBars() {
        getWindow().setStatusBarColor(CANVAS);
        getWindow().setNavigationBarColor(CANVAS);
        int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= 26) {
            flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        }
        getWindow().getDecorView().setSystemUiVisibility(flags);
        if (Build.VERSION.SDK_INT >= 28) {
            WindowManager.LayoutParams params = getWindow().getAttributes();
            params.layoutInDisplayCutoutMode =
                    WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            getWindow().setAttributes(params);
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        // 横竖屏切换时不重建 Activity（保持连接与线程），仅按新方向重建界面并恢复状态
        updateResolution();
        setContentView(buildContentView());
        if (statusText != null) {
            statusText.setText(statusValue);
        }
        renderCasting();
        renderDetail();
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
        root.setBackgroundColor(CANVAS);
        // 顶部标题栏：品牌信息
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);

        ImageView logo = new ImageView(this);
        logo.setImageResource(R.mipmap.ic_launcher);
        logo.setScaleType(ImageView.ScaleType.FIT_CENTER);
        header.addView(logo, new LinearLayout.LayoutParams(dp(40), dp(40)));

        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        titles.setPadding(dp(12), 0, 0, 0);
        TextView appName = new TextView(this);
        appName.setText(getString(R.string.app_name));
        appName.setTextColor(TEXT);
        appName.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
        appName.setSingleLine(true);
        appName.getPaint().setFakeBoldText(true);
        TextView appSub = new TextView(this);
        appSub.setText(TextUtils.isEmpty(appVersion)
                ? "同步手机 App 到电脑"
                : "v" + appVersion + " · 同步手机 App 到电脑");
        appSub.setTextColor(MUTED);
        appSub.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        appSub.setSingleLine(true);
        appSub.setEllipsize(TextUtils.TruncateAt.END);
        titles.addView(appName);
        titles.addView(appSub);
        header.addView(titles, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

        // 连接状态卡片
        LinearLayout statusCard = new LinearLayout(this);
        statusCard.setOrientation(LinearLayout.VERTICAL);
        statusCard.setBackground(rounded(Color.WHITE, 18, LINE));
        statusCard.setPadding(dp(16), dp(15), dp(16), dp(15));
        statusCard.setElevation(dp(1));
        LinearLayout.LayoutParams cardParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        cardParams.topMargin = dp(16);

        LinearLayout statusRow = new LinearLayout(this);
        statusRow.setOrientation(LinearLayout.HORIZONTAL);
        statusRow.setGravity(Gravity.CENTER_VERTICAL);
        statusDot = new View(this);
        statusRow.addView(statusDot, new LinearLayout.LayoutParams(dp(8), dp(8)));
        statusText = new TextView(this);
        statusText.setText(statusValue);
        statusText.setTextColor(TEXT);
        statusText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 15);
        statusText.getPaint().setFakeBoldText(true);
        LinearLayout.LayoutParams statusTextParams = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        statusTextParams.leftMargin = dp(8);
        statusRow.addView(statusText, statusTextParams);
        statusCard.addView(statusRow);

        detailText = new TextView(this);
        detailText.setText(deviceName + " · " + deviceOs);
        detailText.setTextColor(MUTED);
        detailText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        detailText.setPadding(dp(16), dp(5), 0, 0);
        statusCard.addView(detailText);

        // 新版本提示：电脑端携带的手机端 APK 版本高于当前 App 版本时显示（不依赖 ADB）
        updateCard = new LinearLayout(this);
        updateCard.setOrientation(LinearLayout.VERTICAL);
        updateCard.setBackground(rounded(SOFT_ACCENT, 12, 0));
        updateCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        updateTitle = new TextView(this);
        updateTitle.setTextColor(ACCENT);
        updateTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        updateTitle.getPaint().setFakeBoldText(true);
        updateCard.addView(updateTitle);
        updateHint = new TextView(this);
        updateHint.setTextColor(MUTED);
        updateHint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        updateHint.setLineSpacing(0, 1.15f);
        LinearLayout.LayoutParams updateHintParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        updateHintParams.topMargin = dp(3);
        updateCard.addView(updateHint, updateHintParams);
        updateCard.setVisibility(View.GONE);
        LinearLayout.LayoutParams updateCardParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        updateCardParams.topMargin = dp(10);
        statusCard.addView(updateCard, updateCardParams);

        // 投屏状态：柔和强调色块
        LinearLayout castingBox = new LinearLayout(this);
        castingBox.setOrientation(LinearLayout.VERTICAL);
        castingBox.setBackground(rounded(SOFT_ACCENT, 12, 0));
        castingBox.setPadding(dp(12), dp(10), dp(12), dp(10));
        LinearLayout.LayoutParams castingBoxParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        castingBoxParams.topMargin = dp(12);
        castingText = new TextView(this);
        castingText.setText("电脑端还没有选择要投屏的 App");
        castingText.setTextColor(MUTED);
        castingText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        castingBox.addView(castingText);
        statusCard.addView(castingBox, castingBoxParams);

        // 连接电脑：断开 / 等待确认时显示，由用户主动发起连接
        retryButton = new Button(this);
        retryButton.setText("连接电脑");
        retryButton.setTextColor(ACCENT);
        retryButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        retryButton.setAllCaps(false);
        retryButton.getPaint().setFakeBoldText(true);
        retryButton.setBackground(rounded(SOFT_ACCENT, 12, 0));
        retryButton.setPadding(dp(12), dp(10), dp(12), dp(10));
        retryButton.setMinHeight(0);
        retryButton.setMinimumHeight(0);
        retryButton.setElevation(0);
        retryButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                pairRejected = false;
                desktopDisconnected = false;
                manualReconnect = true;
                reconnectAttempt = 0;
                cancelPendingReconnect();
                String host = !TextUtils.isEmpty(discoveredHost) ? discoveredHost : lastHost;
                int port = !TextUtils.isEmpty(discoveredHost) ? discoveredPort : lastPort;
                if (TextUtils.isEmpty(host)) {
                    postStatus("正在搜索电脑…");
                    return;
                }
                connectTo(host, port, false);
            }
        });
        LinearLayout.LayoutParams retryParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        retryParams.topMargin = dp(12);
        statusCard.addView(retryButton, retryParams);

        // 断开连接：已连接时显示，与「重新连接」按钮互斥
        disconnectButton = new Button(this);
        disconnectButton.setText("断开连接");
        disconnectButton.setTextColor(MUTED);
        disconnectButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        disconnectButton.setAllCaps(false);
        disconnectButton.getPaint().setFakeBoldText(true);
        disconnectButton.setBackground(rounded(Color.WHITE, 12, LINE));
        disconnectButton.setPadding(dp(12), dp(10), dp(12), dp(10));
        disconnectButton.setMinHeight(0);
        disconnectButton.setMinimumHeight(0);
        disconnectButton.setElevation(0);
        disconnectButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                disconnectFromPhone();
            }
        });
        LinearLayout.LayoutParams disconnectParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        disconnectParams.topMargin = dp(10);
        statusCard.addView(disconnectButton, disconnectParams);

        // 无线调试引导：投屏依赖 ADB，提供手机端直达设置入口与提示
        wirelessCard = new LinearLayout(this);
        wirelessCard.setOrientation(LinearLayout.VERTICAL);
        wirelessCard.setPadding(dp(12), dp(10), dp(12), dp(10));
        wirelessTitle = new TextView(this);
        wirelessTitle.setTextColor(WARNING);
        wirelessTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        wirelessTitle.getPaint().setFakeBoldText(true);
        wirelessCard.addView(wirelessTitle);
        wirelessHint = new TextView(this);
        wirelessHint.setTextColor(MUTED);
        wirelessHint.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        wirelessHint.setLineSpacing(0, 1.15f);
        LinearLayout.LayoutParams hintParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        hintParams.topMargin = dp(3);
        wirelessCard.addView(wirelessHint, hintParams);
        wirelessSettingsButton = new Button(this);
        wirelessSettingsButton.setText("前往无线调试设置");
        wirelessSettingsButton.setTextColor(ACCENT);
        wirelessSettingsButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        wirelessSettingsButton.setAllCaps(false);
        wirelessSettingsButton.getPaint().setFakeBoldText(true);
        wirelessSettingsButton.setBackground(rounded(Color.WHITE, 10, LINE));
        wirelessSettingsButton.setPadding(dp(12), dp(9), dp(12), dp(9));
        wirelessSettingsButton.setMinHeight(0);
        wirelessSettingsButton.setMinimumHeight(0);
        wirelessSettingsButton.setElevation(0);
        wirelessSettingsButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                openWirelessDebuggingSettings();
            }
        });
        LinearLayout.LayoutParams wirelessButtonParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        wirelessButtonParams.topMargin = dp(8);
        wirelessCard.addView(wirelessSettingsButton, wirelessButtonParams);
        LinearLayout.LayoutParams wirelessCardParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        wirelessCardParams.topMargin = dp(10);
        statusCard.addView(wirelessCard, wirelessCardParams);

        updateRetryButton();
        refreshWirelessDebuggingState();
        registerWirelessSettingsObserver();

        root.setOrientation(LinearLayout.VERTICAL);
        root.addView(header);
        root.addView(statusCard, cardParams);

        updateStatusDot();
        applyWindowInsets(root);
        rootView = root;
        return root;
    }

    /** 适配状态栏、导航栏与刘海屏安全区：在基础内边距上叠加系统栏与挖孔安全区 */
    private void applyWindowInsets(final View root) {
        final int baseLeft = dp(16);
        final int baseTop = dp(18);
        final int baseRight = dp(16);
        final int baseBottom = dp(12);
        root.setPadding(baseLeft, baseTop, baseRight, baseBottom);
        root.setOnApplyWindowInsetsListener(new View.OnApplyWindowInsetsListener() {
            @Override
            public WindowInsets onApplyWindowInsets(View view, WindowInsets insets) {
                int left = insets.getSystemWindowInsetLeft();
                int top = insets.getSystemWindowInsetTop();
                int right = insets.getSystemWindowInsetRight();
                int bottom = insets.getSystemWindowInsetBottom();
                if (Build.VERSION.SDK_INT >= 28) {
                    DisplayCutout cutout = insets.getDisplayCutout();
                    if (cutout != null) {
                        left = Math.max(left, cutout.getSafeInsetLeft());
                        top = Math.max(top, cutout.getSafeInsetTop());
                        right = Math.max(right, cutout.getSafeInsetRight());
                        bottom = Math.max(bottom, cutout.getSafeInsetBottom());
                    }
                }
                view.setPadding(baseLeft + left, baseTop + top, baseRight + right, baseBottom + bottom);
                return insets;
            }
        });
        root.requestApplyInsets();
    }

    // ---------------------------------------------------------------- 已安装应用

    static class UploadTask {
        File tempFile;
        File targetFile;
        FileOutputStream stream;
        long size;
        long written;
        boolean overwrite;
    }

    static class DownloadTask {
        File file;
        FileInputStream stream;
        long size;
        long offset;
    }

    static class StorageError extends Exception {
        final String code;

        StorageError(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    static class AppEntry {
        String label;
        String pkg;
        // 应用图标版本（PackageInfo.lastUpdateTime），桌面端据此判断本地缓存是否仍有效
        long iconVersion;
        // 仅用于按需生成图标数据
        Drawable drawable;
        // 应用图标的 PNG data URL（按需生成并缓存到本机 cacheDir/icons）
        String iconData;
        // 是否可通过 adb uninstall 卸载（系统预装应用不可卸载）
        boolean uninstallable = true;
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
                PackageInfo packageInfo = pm.getPackageInfo(pkg, 0);
                entry.iconVersion = packageInfo.lastUpdateTime;
                ApplicationInfo applicationInfo = packageInfo.applicationInfo;
                boolean systemApp = applicationInfo != null
                        && (applicationInfo.flags & (ApplicationInfo.FLAG_SYSTEM
                        | ApplicationInfo.FLAG_UPDATED_SYSTEM_APP)) != 0;
                entry.uninstallable = !systemApp;
            } catch (Exception ignored) {
                entry.iconVersion = 0;
                entry.uninstallable = true;
            }
            // 图标不再在启动时全量加载 / 编码，仅在电脑端请求时按需读取
            result.add(entry);
        }
        Collections.sort(result, new Comparator<AppEntry>() {
            @Override
            public int compare(AppEntry a, AppEntry b) {
                return a.label.compareToIgnoreCase(b.label);
            }
        });
        pruneIconCache(result);
        return result;
    }

    private File iconCacheDir() {
        File dir = new File(getCacheDir(), "icons");
        if (!dir.exists()) {
            dir.mkdirs();
        }
        return dir;
    }

    private String iconCacheName(AppEntry entry) {
        return entry.pkg.replaceAll("[^a-zA-Z0-9._-]", "_") + "-" + entry.iconVersion + ".png";
    }

    /** 清理已卸载或已更新版本遗留的图标缓存文件 */
    private void pruneIconCache(List<AppEntry> apps) {
        try {
            Set<String> expected = new HashSet<String>();
            for (AppEntry app : apps) {
                expected.add(iconCacheName(app));
            }
            File[] files = iconCacheDir().listFiles();
            if (files == null) {
                return;
            }
            for (File file : files) {
                if (file.isFile() && !expected.contains(file.getName())) {
                    file.delete();
                }
            }
        } catch (Exception ignored) {
            // 缓存清理失败不影响功能
        }
    }

    private static byte[] readFileBytes(File file) throws IOException {
        FileInputStream input = new FileInputStream(file);
        try {
            ByteArrayOutputStream output = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            int count;
            while ((count = input.read(buffer)) >= 0) {
                output.write(buffer, 0, count);
            }
            return output.toByteArray();
        } finally {
            try {
                input.close();
            } catch (Exception ignored) {
            }
        }
    }

    private static void writeFileBytes(File file, byte[] bytes) {
        FileOutputStream output = null;
        try {
            output = new FileOutputStream(file);
            output.write(bytes);
        } catch (Exception ignored) {
            // 写缓存失败时下次重新生成
        } finally {
            if (output != null) {
                try {
                    output.close();
                } catch (Exception ignored) {
                }
            }
        }
    }

    /** 按需获取应用图标 data URL：内存缓存 -> 本机磁盘缓存 -> 实时绘制并写入磁盘缓存 */
    private String getIconData(AppEntry entry) {
        if (entry.iconData != null) {
            return entry.iconData;
        }
        File file = new File(iconCacheDir(), iconCacheName(entry));
        try {
            if (file.isFile() && file.length() > 0) {
                byte[] bytes = readFileBytes(file);
                entry.iconData = "data:image/png;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP);
                return entry.iconData;
            }
        } catch (Exception ignored) {
            // 缓存不可读时重新生成
        }
        try {
            Drawable drawable = entry.drawable != null
                    ? entry.drawable
                    : getPackageManager().getApplicationIcon(entry.pkg);
            entry.drawable = drawable;
            String data = drawableToDataUrl(drawable);
            if (data != null) {
                entry.iconData = data;
                int comma = data.indexOf(',');
                if (comma > 0) {
                    try {
                        byte[] bytes = Base64.decode(data.substring(comma + 1), Base64.DEFAULT);
                        writeFileBytes(file, bytes);
                    } catch (Exception ignored) {
                        // 写磁盘缓存失败不影响本次返回
                    }
                }
            }
            return data;
        } catch (Exception e) {
            return null;
        }
    }

    // ---------------------------------------------------------------- 安全（TLS 与配对）

    /**
     * 构建 TLS 上下文：使用打包在 assets 中的自签证书与 PKCS12 私钥（与桌面端一致），
     * 客户端 / 服务端均固定校验同一证书，防止局域网内明文窃听与中间人替换。
     */
    private SSLContext buildSslContext() throws Exception {
        KeyStore keyStore = KeyStore.getInstance("PKCS12");
        InputStream keyInput = getAssets().open("echo-tls.p12");
        try {
            keyStore.load(keyInput, TLS_STORE_PASSWORD.toCharArray());
        } finally {
            keyInput.close();
        }
        KeyManagerFactory keyManagerFactory =
                KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        keyManagerFactory.init(keyStore, TLS_STORE_PASSWORD.toCharArray());

        CertificateFactory certificateFactory = CertificateFactory.getInstance("X.509");
        InputStream certInput = getAssets().open("echo-tls.crt");
        final X509Certificate pinned;
        try {
            pinned = (X509Certificate) certificateFactory.generateCertificate(certInput);
        } finally {
            certInput.close();
        }
        final byte[] pinnedEncoded = pinned.getEncoded();
        TrustManager[] trustManagers = new TrustManager[] {
                new X509TrustManager() {
                    @Override
                    public void checkClientTrusted(X509Certificate[] chain, String authType)
                            throws CertificateException {
                        checkPinned(chain, pinnedEncoded);
                    }

                    @Override
                    public void checkServerTrusted(X509Certificate[] chain, String authType)
                            throws CertificateException {
                        checkPinned(chain, pinnedEncoded);
                    }

                    @Override
                    public X509Certificate[] getAcceptedIssuers() {
                        return new X509Certificate[] { pinned };
                    }
                }
        };
        SSLContext context = SSLContext.getInstance("TLS");
        context.init(keyManagerFactory.getKeyManagers(), trustManagers, null);
        return context;
    }

    private static void checkPinned(X509Certificate[] chain, byte[] pinnedEncoded)
            throws CertificateException {
        if (chain == null || chain.length == 0) {
            throw new CertificateException("缺少服务端证书");
        }
        try {
            if (!Arrays.equals(chain[0].getEncoded(), pinnedEncoded)) {
                throw new CertificateException("证书与内置证书不匹配");
            }
        } catch (CertificateEncodingException e) {
            throw new CertificateException(e);
        }
    }

    private void saveSessionToken(String token) {
        sessionToken = token;
        try {
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(PREF_TOKEN, token)
                    .apply();
        } catch (Exception ignored) {
        }
    }

    private void clearSessionToken() {
        sessionToken = "";
        try {
            getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .remove(PREF_TOKEN)
                    .apply();
        } catch (Exception ignored) {
        }
    }

    // ---------------------------------------------------------------- 网络

    private void startUdpDiscovery() {
        new Thread(new Runnable() {
            @Override
            public void run() {
                while (running) {
                    DatagramSocket udp = null;
                    WifiManager.MulticastLock lock = null;
                    try {
                        // 部分厂商 ROM 默认丢弃局域网广播 / 组播，持有 MulticastLock 可提高接收成功率
                        try {
                            WifiManager wifi = (WifiManager) getApplicationContext()
                                    .getSystemService(Context.WIFI_SERVICE);
                            if (wifi != null) {
                                lock = wifi.createMulticastLock("echo-discovery");
                                lock.setReferenceCounted(false);
                                lock.acquire();
                                multicastLock = lock;
                            }
                        } catch (Exception ignored) {
                        }
                        udp = new DatagramSocket(null);
                        udp.setReuseAddress(true);
                        udp.setBroadcast(true);
                        udp.bind(new InetSocketAddress(DISCOVERY_UDP_PORT));
                        udp.setSoTimeout(1000);
                        udpRef = udp;
                        byte[] buffer = new byte[2048];
                        long lastAnnounce = 0;
                        while (running) {
                            long now = System.currentTimeMillis();
                            if (now - lastAnnounce >= 3000) {
                                announcePhone(udp);
                                lastAnnounce = now;
                            }
                            try {
                                DatagramPacket packet = new DatagramPacket(buffer, buffer.length);
                                udp.receive(packet);
                                String text = new String(packet.getData(), 0, packet.getLength(),
                                        StandardCharsets.UTF_8).trim();
                                try {
                                    JSONObject message = new JSONObject(text);
                                    if ("echo-host".equals(message.optString("type"))) {
                                        String host = message.optString("host");
                                        int port = message.optInt("port", DESKTOP_TCP_PORT);
                                        if (!TextUtils.isEmpty(host)) {
                                            discoveredHost = host.trim();
                                            discoveredPort = port;
                                            // 只记录发现的电脑，由用户点击「连接电脑」主动发起连接
                                            if (!connected && socketRef == null) {
                                                postStatus("发现电脑，请点击「连接电脑」");
                                            }
                                        }
                                    }
                                } catch (Exception ignored) {
                                    // 忽略非本协议广播
                                }
                            } catch (SocketTimeoutException timeout) {
                                // 超时仅用于周期广播与检查 running
                            }
                        }
                    } catch (Exception e) {
                        if (running) {
                            postStatus("局域网自动发现不可用，请确认手机与电脑处于同一 Wi-Fi");
                        }
                        try {
                            Thread.sleep(3000);
                        } catch (InterruptedException ignored) {
                            break;
                        }
                    } finally {
                        if (udp != null) {
                            try {
                                udp.close();
                            } catch (Exception ignored) {
                            }
                        }
                        if (lock != null) {
                            try {
                                lock.release();
                            } catch (Exception ignored) {
                            }
                        }
                        if (multicastLock == lock) {
                            multicastLock = null;
                        }
                    }
                }
            }
        }).start();
    }

    /** 周期广播 echo-phone：即使手机收不到电脑广播，电脑端也能在局域网列表中发现并主动连入 */
    private void announcePhone(DatagramSocket udp) {
        try {
            JSONObject payload = new JSONObject();
            payload.put("type", "echo-phone");
            payload.put("id", deviceId);
            payload.put("name", deviceName);
            payload.put("os", deviceOs);
            payload.put("port", PHONE_LISTEN_PORT);
            byte[] data = payload.toString().getBytes(StandardCharsets.UTF_8);
            try {
                udp.send(new DatagramPacket(data, data.length,
                        java.net.InetAddress.getByName("255.255.255.255"), DISCOVERY_UDP_PORT));
            } catch (Exception ignored) {
            }
            try {
                for (NetworkInterface iface : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                    if (!iface.isUp() || iface.isLoopback()) {
                        continue;
                    }
                    for (InterfaceAddress address : iface.getInterfaceAddresses()) {
                        if (address.getBroadcast() != null) {
                            udp.send(new DatagramPacket(data, data.length,
                                    address.getBroadcast(), DISCOVERY_UDP_PORT));
                        }
                    }
                }
            } catch (Exception ignored) {
                // 子网广播不可用时仅使用全局广播
            }
        } catch (Exception ignored) {
        }
    }

    /** 监听 53620（TLS）：接受电脑端主动连入（手动 IP / 重新投屏），复用同一套协议处理 */
    private void startPhoneServer() {
        if (sslContext == null) {
            postStatus("TLS 初始化失败，无法监听电脑连接");
            return;
        }
        new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    SSLServerSocket server = (SSLServerSocket) sslContext.getServerSocketFactory()
                            .createServerSocket();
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
                                try {
                                    SSLSocket sslSocket = (SSLSocket) socket;
                                    sslSocket.setUseClientMode(false);
                                    sslSocket.startHandshake();
                                } catch (Exception e) {
                                    try {
                                        socket.close();
                                    } catch (Exception ignored) {
                                    }
                                    return;
                                }
                                // 电脑主动连入：手机端弹框确认是否允许连接
                                if (!confirmDesktopConnection(remote)) {
                                    try {
                                        socket.close();
                                    } catch (Exception ignored) {
                                    }
                                    return;
                                }
                                synchronized (MainActivity.this) {
                                    // 电脑主动连入时替换旧会话，保证手动连接 / 重新投屏始终生效
                                    closeSocket();
                                    socketRef = socket;
                                    connectedHost = remote;
                                    connectedPort = PHONE_LISTEN_PORT;
                                    // 下次主动重连应连桌面端 TCP 53621，而不是手机自身监听端口
                                    lastHost = remote;
                                    lastPort = DESKTOP_TCP_PORT;
                                    pairRejected = false;
                                    desktopDisconnected = false;
                                    reconnectAttempt = 0;
                                    cancelPendingReconnect();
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

    /**
     * 电脑端主动连接手机时，在手机端弹出确认框询问是否允许连接。
     * 用户允许后返回 true；拒绝、取消、超时或界面不可用时返回 false。
     */
    private boolean confirmDesktopConnection(final String remote) {
        if (!running || isFinishing()) {
            return false;
        }
        final CountDownLatch latch = new CountDownLatch(1);
        final boolean[] allowed = new boolean[] { false };
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (!running || isFinishing()) {
                    latch.countDown();
                    return;
                }
                try {
                    new AlertDialog.Builder(MainActivity.this)
                            .setTitle("电脑请求连接")
                            .setMessage("电脑" + (TextUtils.isEmpty(remote) ? "" : "（" + remote + "）")
                                    + "请求连接这台手机，是否允许？")
                            .setPositiveButton("允许连接", new android.content.DialogInterface.OnClickListener() {
                                @Override
                                public void onClick(android.content.DialogInterface dialog, int which) {
                                    allowed[0] = true;
                                    latch.countDown();
                                }
                            })
                            .setNegativeButton("拒绝", new android.content.DialogInterface.OnClickListener() {
                                @Override
                                public void onClick(android.content.DialogInterface dialog, int which) {
                                    allowed[0] = false;
                                    latch.countDown();
                                }
                            })
                            .setOnCancelListener(new android.content.DialogInterface.OnCancelListener() {
                                @Override
                                public void onCancel(android.content.DialogInterface dialog) {
                                    allowed[0] = false;
                                    latch.countDown();
                                }
                            })
                            .show();
                } catch (Exception e) {
                    allowed[0] = false;
                    latch.countDown();
                }
            }
        });
        try {
            if (!latch.await(60, TimeUnit.SECONDS)) {
                return false;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return false;
        }
        return allowed[0];
    }

    /** 电脑端拒绝 / 主动断开后暂停自动重连，等待用户手动点击「连接电脑」 */
    private boolean isReconnectPaused() {
        return pairRejected || desktopDisconnected;
    }

    private void connectTo(final String host, final int port, final boolean throttle) {
        if (sslContext == null) {
            postStatus("TLS 初始化失败，无法连接电脑");
            return;
        }
        // 电脑端拒绝或主动断开后暂停 UDP 广播触发的自动重连，避免反复重连；点击「重新连接」会先清除标记
        if (throttle && isReconnectPaused()) {
            return;
        }
        synchronized (this) {
            Socket current = socketRef;
            if (current != null && !current.isClosed() && host.equals(connectedHost) && port == connectedPort) {
                return;
            }
            long now = System.currentTimeMillis();
            if (throttle && now - lastConnectAttempt < 2500) {
                return;
            }
            lastConnectAttempt = now;
            lastHost = host;
            lastPort = port;
            cancelPendingReconnect();
            closeSocket();
        }
        postStatus("正在连接 " + host + ":" + port + "…");

        new Thread(new Runnable() {
            @Override
            public void run() {
                SSLSocket socket = null;
                try {
                    socket = (SSLSocket) sslContext.getSocketFactory().createSocket();
                    socket.connect(new InetSocketAddress(host, port), 4000);
                    socket.setTcpNoDelay(true);
                    socket.startHandshake();
                    synchronized (MainActivity.this) {
                        if (!running) {
                            try {
                                socket.close();
                            } catch (Exception ignored) {
                            }
                            return;
                        }
                        socketRef = socket;
                        connectedHost = host;
                        connectedPort = port;
                        lastHost = host;
                        lastPort = port;
                        writer = new BufferedWriter(new OutputStreamWriter(
                                socket.getOutputStream(), StandardCharsets.UTF_8));
                    }
                } catch (Exception e) {
                    if (socket != null) {
                        try {
                            socket.close();
                        } catch (Exception ignored) {
                        }
                    }
                    // 连接失败或握手失败：不自动重试，等待用户再次点击「连接电脑」或重新扫码
                    if (running) {
                        postStatus("无法连接电脑，请点击「连接电脑」重试");
                    }
                    return;
                }
                runSession(socket);
            }
        }).start();
    }

    /** 取消待执行的重连任务（连接成功 / 手动重连时调用） */
    private void cancelPendingReconnect() {
        Runnable pending = pendingReconnect;
        if (pending != null) {
            mainHandler.removeCallbacks(pending);
            pendingReconnect = null;
        }
    }

    /** 断线后按指数退避重连（1s、2s、4s … 上限 30s），状态卡片只显示静态等待提示 */
    private void scheduleReconnect() {
        if (!running || isReconnectPaused()) {
            return;
        }
        final String host = lastHost;
        final int port = lastPort;
        if (TextUtils.isEmpty(host)) {
            postStatus(hasConnected ? "电脑端已断开，正在搜索电脑…" : "正在搜索电脑…");
            return;
        }
        cancelPendingReconnect();
        reconnectAttempt += 1;
        final int attempt = reconnectAttempt;
        long delay = 1000L * (1L << Math.min(attempt - 1, 5));
        if (delay > 30000L) {
            delay = 30000L;
        }
        final long delayMs = delay;
        // 不展示倒计时 / 重试次数，避免电脑端断开后手机状态栏一直闪烁「几秒后重试」
        postStatus("正在搜索电脑…");
        final Runnable task = new Runnable() {
            @Override
            public void run() {
                if (pendingReconnect == this) {
                    pendingReconnect = null;
                }
                if (running && !isReconnectPaused() && socketRef == null) {
                    connectTo(host, port, false);
                }
            }
        };
        pendingReconnect = task;
        mainHandler.postDelayed(task, delayMs);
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
                            renderCasting();
                        }
                    });
                    if (desktopDisconnected) {
                        postStatus("电脑端已断开连接，请点击「连接电脑」");
                    } else if (pairRejected) {
                        postStatus("电脑端已拒绝连接，请点击「连接电脑」重试");
                    } else {
                        postStatus("与电脑的连接已断开，请点击「连接电脑」重新连接");
                    }
                }
            }
        }
    }

    private void closeSocket() {
        connected = false;
        updateRetryButton();
        closeStorageTransfers();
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
            device.put("model", deviceModel);
            device.put("os", deviceOs);
            device.put("platform", "android");
            device.put("packageName", getPackageName());
            device.put("connection", "wifi");
            hello.put("device", device);
            // 仅上报 App 元数据与图标版本；图标由电脑端按需发起 icon-request 后再传输
            hello.put("apps", buildAppsJson());
            if (!TextUtils.isEmpty(sessionToken)) {
                hello.put("token", sessionToken);
            }
            if (manualReconnect) {
                hello.put("manual", true);
            }
            hello.put("battery", readBattery());
            hello.put("charging", readCharging());
            hello.put("resolution", resolution);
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
                item.put("iconVersion", app.iconVersion);
                item.put("uninstallable", app.uninstallable);
                array.put(item);
            } catch (Exception ignored) {
            }
        }
        return array;
    }

    /** 响应电脑端 icon-request：按需生成 / 读取本机缓存图标并分批返回（每批 ≤20 个且 ≤200KB） */
    private void sendIcons(final List<String> ids) {
        Map<String, AppEntry> map = new HashMap<String, AppEntry>();
        for (AppEntry app : installedApps) {
            map.put(app.pkg, app);
        }
        JSONObject batch = new JSONObject();
        int count = 0;
        int bytes = 0;
        for (String pkg : ids) {
            AppEntry entry = map.get(pkg);
            if (entry == null) {
                continue;
            }
            String data = getIconData(entry);
            if (data == null) {
                continue;
            }
            try {
                batch.put(pkg, data);
            } catch (Exception e) {
                continue;
            }
            count += 1;
            bytes += data.length();
            if (count >= ICON_BATCH_COUNT || bytes >= ICON_BATCH_BYTES) {
                sendIconBatch(batch);
                batch = new JSONObject();
                count = 0;
                bytes = 0;
            }
        }
        if (count > 0) {
            sendIconBatch(batch);
        }
    }

    private void sendIconBatch(JSONObject icons) {
        try {
            JSONObject message = new JSONObject();
            message.put("type", "icon-data");
            message.put("icons", icons);
            send(message);
        } catch (Exception ignored) {
        }
    }

    private void sendStatus() {
        try {
            JSONObject status = new JSONObject();
            status.put("type", "status");
            status.put("battery", readBattery());
            status.put("charging", readCharging());
            status.put("resolution", resolution);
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

    private void handleStorageMessage(JSONObject message) {
        String requestId = message.optString("requestId", "");
        String type = message.optString("type", "");
        try {
            if ("storage-list".equals(type)) {
                handleStorageList(requestId, message);
            } else if ("storage-mkdir".equals(type)) {
                handleStorageMkdir(requestId, message);
            } else if ("storage-rename".equals(type)) {
                handleStorageRename(requestId, message);
            } else if ("storage-delete".equals(type)) {
                handleStorageDelete(requestId, message);
            } else if ("storage-open-permission".equals(type)) {
                handleStorageOpenPermission(requestId);
            } else if ("storage-upload-start".equals(type)) {
                handleStorageUploadStart(requestId, message);
            } else if ("storage-upload-chunk".equals(type)) {
                handleStorageUploadChunk(requestId, message);
            } else if ("storage-upload-finish".equals(type)) {
                handleStorageUploadFinish(requestId, message);
            } else if ("storage-upload-cancel".equals(type)) {
                cancelUploadTask(requestId, message.optString("transferId", ""));
            } else if ("storage-download-start".equals(type)) {
                handleStorageDownloadStart(requestId, message);
            } else if ("storage-download-chunk".equals(type)) {
                handleStorageDownloadChunk(requestId, message);
            } else if ("storage-download-end".equals(type)) {
                closeDownloadTask(requestId, message.optString("transferId", ""));
            } else if ("storage-transfer-cancel".equals(type)) {
                cancelDownloadTask(requestId, message.optString("transferId", ""));
            } else {
                sendStorageError(requestId, "not_supported", "不支持的操作");
            }
        } catch (StorageError error) {
            sendStorageError(requestId, error.code, error.getMessage());
        } catch (Exception error) {
            sendStorageError(requestId, "io_error", "手机端读写失败");
        }
    }

    private void sendStorageOk(String requestId, JSONObject data) {
        try {
            JSONObject reply = new JSONObject();
            reply.put("type", "storage-response");
            reply.put("requestId", requestId);
            reply.put("ok", true);
            if (data != null) {
                reply.put("data", data);
            }
            send(reply);
        } catch (Exception ignored) {
        }
    }

    private void sendStorageError(String requestId, String code, String message) {
        try {
            JSONObject reply = new JSONObject();
            reply.put("type", "storage-response");
            reply.put("requestId", requestId);
            reply.put("ok", false);
            reply.put("code", code);
            reply.put("error", message == null || message.isEmpty() ? "操作失败" : message);
            send(reply);
        } catch (Exception ignored) {
        }
    }

    private boolean hasLegacyStoragePermission() {
        return checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE)
                == PackageManager.PERMISSION_GRANTED
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                == PackageManager.PERMISSION_GRANTED;
    }

    private boolean hasStoragePermission() {
        // targetSdk 29 及以下继续走传统存储权限；Android 11+ 仅当 targetSdk >= 30 时才需要「所有文件访问权限」
        if (getApplicationInfo().targetSdkVersion >= 30) {
            if (Build.VERSION.SDK_INT >= 30) {
                return Environment.isExternalStorageManager();
            }
            return hasLegacyStoragePermission();
        }
        if (Build.VERSION.SDK_INT >= 30 && Environment.isExternalStorageManager()) {
            return true;
        }
        return hasLegacyStoragePermission();
    }

    private void requireStoragePermission() throws StorageError {
        if (!hasStoragePermission()) {
            throw new StorageError("permission_required", "需要开启手机「所有文件访问权限」");
        }
    }

    private File storageRoot() throws IOException {
        return Environment.getExternalStorageDirectory().getCanonicalFile();
    }

    private File resolveStoragePath(String rawPath) throws StorageError {
        try {
            File root = storageRoot();
            if (rawPath == null || rawPath.trim().isEmpty()) {
                return root;
            }
            File file = new File(rawPath).getCanonicalFile();
            String rootPath = root.getAbsolutePath();
            String filePath = file.getAbsolutePath();
            if (!filePath.equals(rootPath) && !filePath.startsWith(rootPath + File.separator)) {
                throw new StorageError("access_denied", "不能访问内部存储以外的路径");
            }
            return file;
        } catch (IOException error) {
            throw new StorageError("io_error", "无法解析路径");
        }
    }

    private void validateStorageName(String name) throws StorageError {
        if (TextUtils.isEmpty(name)
                || ".".equals(name)
                || "..".equals(name)
                || name.contains("/")
                || name.contains("\\")
                || name.indexOf('\0') >= 0
                || name.length() > 255) {
            throw new StorageError("invalid_name", "名称无效，不能包含 / 或使用 . / ..");
        }
    }

    private void handleStorageList(String requestId, JSONObject message) throws Exception {
        requireStoragePermission();
        File root = storageRoot();
        File dir = resolveStoragePath(message.optString("path", ""));
        if (!dir.exists()) {
            throw new StorageError("not_found", "目录不存在");
        }
        if (!dir.isDirectory()) {
            throw new StorageError("invalid_name", "目标不是文件夹");
        }
        File[] children = dir.listFiles();
        if (children == null) {
            throw new StorageError("access_denied", "无法读取该目录");
        }
        List<File> sorted = new ArrayList<File>(Arrays.asList(children));
        Collections.sort(sorted, new Comparator<File>() {
            @Override
            public int compare(File left, File right) {
                boolean leftDir = left.isDirectory();
                boolean rightDir = right.isDirectory();
                if (leftDir != rightDir) {
                    return leftDir ? -1 : 1;
                }
                return left.getName().compareToIgnoreCase(right.getName());
            }
        });
        JSONArray entries = new JSONArray();
        for (File child : sorted) {
            if (child.getName().startsWith(".echo-upload-") && child.getName().endsWith(".part")) {
                continue;
            }
            JSONObject item = new JSONObject();
            item.put("name", child.getName());
            item.put("path", child.getAbsolutePath());
            item.put("isDir", child.isDirectory());
            item.put("size", child.isDirectory() ? 0 : Math.max(0L, child.length()));
            item.put("modified", child.lastModified());
            item.put("readable", child.canRead());
            entries.put(item);
        }
        JSONObject data = new JSONObject();
        data.put("path", dir.getAbsolutePath());
        data.put("root", root.getAbsolutePath());
        File parentFile = dir.getParentFile();
        if (parentFile != null && !dir.getAbsolutePath().equals(root.getAbsolutePath())) {
            File canonicalParent = parentFile.getCanonicalFile();
            String parentPath = canonicalParent.getAbsolutePath();
            if (parentPath.equals(root.getAbsolutePath())
                    || parentPath.startsWith(root.getAbsolutePath() + File.separator)) {
                data.put("parent", parentPath);
            } else {
                data.put("parent", JSONObject.NULL);
            }
        } else {
            data.put("parent", JSONObject.NULL);
        }
        data.put("entries", entries);
        StatFs stat = new StatFs(root.getAbsolutePath());
        JSONObject usage = new JSONObject();
        usage.put("totalBytes", stat.getTotalBytes());
        usage.put("freeBytes", stat.getAvailableBytes());
        data.put("usage", usage);
        sendStorageOk(requestId, data);
    }

    private void handleStorageMkdir(String requestId, JSONObject message) throws Exception {
        requireStoragePermission();
        File dir = resolveStoragePath(message.optString("path", ""));
        if (!dir.exists() || !dir.isDirectory()) {
            throw new StorageError("not_found", "父目录不存在");
        }
        if (!dir.canWrite()) {
            throw new StorageError("access_denied", "不能在该目录创建文件夹");
        }
        String name = message.optString("name", "");
        validateStorageName(name);
        File target = new File(dir, name);
        File canonical = target.getCanonicalFile();
        resolveStoragePath(canonical.getAbsolutePath());
        if (target.exists()) {
            throw new StorageError("already_exists", "同名文件或文件夹已存在");
        }
        if (!target.mkdir()) {
            throw new StorageError("io_error", "创建文件夹失败");
        }
        JSONObject data = new JSONObject();
        data.put("path", target.getAbsolutePath());
        sendStorageOk(requestId, data);
    }

    private void handleStorageRename(String requestId, JSONObject message) throws Exception {
        requireStoragePermission();
        File root = storageRoot();
        File source = resolveStoragePath(message.optString("path", ""));
        if (!source.exists()) {
            throw new StorageError("not_found", "文件或文件夹不存在");
        }
        if (source.getAbsolutePath().equals(root.getAbsolutePath())) {
            throw new StorageError("access_denied", "不能重命名内部存储根目录");
        }
        String newName = message.optString("newName", "");
        validateStorageName(newName);
        File target = new File(source.getParentFile(), newName);
        resolveStoragePath(target.getCanonicalFile().getAbsolutePath());
        if (target.exists() && !target.getAbsolutePath().equals(source.getAbsolutePath())) {
            throw new StorageError("already_exists", "同名文件或文件夹已存在");
        }
        if (!source.renameTo(target)) {
            throw new StorageError("io_error", "重命名失败");
        }
        JSONObject data = new JSONObject();
        data.put("path", target.getAbsolutePath());
        sendStorageOk(requestId, data);
    }

    private void handleStorageDelete(String requestId, JSONObject message) throws Exception {
        requireStoragePermission();
        File root = storageRoot();
        JSONArray paths = message.optJSONArray("paths");
        if (paths == null || paths.length() == 0) {
            throw new StorageError("invalid_name", "缺少要删除的路径");
        }
        for (int i = 0; i < paths.length(); i += 1) {
            String rawPath = paths.optString(i, "");
            if (rawPath.trim().isEmpty()) {
                continue;
            }
            File target = resolveStoragePath(rawPath);
            if (target.getAbsolutePath().equals(root.getAbsolutePath())) {
                throw new StorageError("access_denied", "不能删除内部存储根目录");
            }
            if (!target.exists()) {
                throw new StorageError("not_found", "文件或文件夹不存在");
            }
            if (!deleteRecursively(target)) {
                throw new StorageError("io_error", "删除失败");
            }
        }
        sendStorageOk(requestId, new JSONObject());
    }

    private boolean deleteRecursively(File file) {
        if (file.isDirectory()) {
            File[] children = file.listFiles();
            if (children != null) {
                for (File child : children) {
                    if (!deleteRecursively(child)) {
                        return false;
                    }
                }
            }
        }
        return file.delete();
    }

    private void handleStorageOpenPermission(final String requestId) throws Exception {
        JSONObject data = new JSONObject();
        if (hasStoragePermission()) {
            data.put("granted", true);
            data.put("opened", false);
            sendStorageOk(requestId, data);
            return;
        }
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (Build.VERSION.SDK_INT >= 30 && getApplicationInfo().targetSdkVersion >= 30) {
                    try {
                        Intent intent = new Intent(
                                Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION,
                                Uri.parse("package:" + getPackageName()));
                        startActivity(intent);
                    } catch (Exception error) {
                        try {
                            startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
                        } catch (Exception ignored) {
                        }
                    }
                } else {
                    requestPermissions(new String[] {
                            Manifest.permission.READ_EXTERNAL_STORAGE,
                            Manifest.permission.WRITE_EXTERNAL_STORAGE
                    }, STORAGE_MKDIR_REQUEST);
                }
            }
        });
        data.put("granted", false);
        data.put("opened", true);
        sendStorageOk(requestId, data);
    }

    private void handleStorageUploadStart(String requestId, JSONObject message) throws Exception {
        requireStoragePermission();
        String transferId = message.optString("transferId", "");
        if (TextUtils.isEmpty(transferId)) {
            throw new StorageError("invalid_name", "缺少传输标识");
        }
        String name = message.optString("name", "");
        validateStorageName(name);
        long size = message.optLong("size", -1);
        if (size < 0) {
            throw new StorageError("invalid_name", "文件大小无效");
        }
        boolean overwrite = message.optBoolean("overwrite", false);
        File dir = resolveStoragePath(message.optString("dir", ""));
        if (!dir.exists() || !dir.isDirectory()) {
            throw new StorageError("not_found", "目标目录不存在");
        }
        if (!dir.canWrite()) {
            throw new StorageError("access_denied", "目标目录不可写");
        }
        File target = resolveStoragePath(new File(dir, name).getCanonicalFile().getAbsolutePath());
        if (target.exists()) {
            if (!overwrite || target.isDirectory()) {
                throw new StorageError("already_exists", "同名文件或文件夹已存在");
            }
        }
        UploadTask task = new UploadTask();
        task.targetFile = target;
        task.size = size;
        task.written = 0;
        task.overwrite = overwrite;
        String safeId = transferId.replaceAll("[^A-Za-z0-9._-]", "_");
        task.tempFile = new File(dir, ".echo-upload-" + safeId + ".part");
        synchronized (storageLock) {
            UploadTask existing = uploadTasks.remove(transferId);
            if (existing != null) {
                closeUploadTask(existing, true);
            }
            try {
                task.stream = new FileOutputStream(task.tempFile, false);
            } catch (IOException error) {
                throw new StorageError("io_error", "无法创建临时文件");
            }
            uploadTasks.put(transferId, task);
        }
        JSONObject data = new JSONObject();
        data.put("transferId", transferId);
        data.put("offset", 0);
        sendStorageOk(requestId, data);
    }

    private void handleStorageUploadChunk(String requestId, JSONObject message) throws Exception {
        String transferId = message.optString("transferId", "");
        String encoded = message.optString("data", "");
        byte[] chunk;
        try {
            chunk = Base64.decode(encoded, Base64.DEFAULT);
        } catch (IllegalArgumentException error) {
            throw new StorageError("io_error", "数据块无效");
        }
        UploadTask task;
        synchronized (storageLock) {
            task = uploadTasks.get(transferId);
        }
        if (task == null) {
            throw new StorageError("not_found", "上传任务不存在");
        }
        long offset = message.optLong("offset", task.written);
        if (offset != task.written) {
            throw new StorageError("io_error", "上传分块顺序错误");
        }
        if (task.written + chunk.length > task.size) {
            cleanupUploadTask(transferId);
            throw new StorageError("io_error", "上传数据超过文件大小");
        }
        try {
            task.stream.write(chunk);
            task.written += chunk.length;
        } catch (IOException error) {
            cleanupUploadTask(transferId);
            throw new StorageError("io_error", "写入手机文件失败");
        }
        JSONObject data = new JSONObject();
        data.put("offset", task.written);
        sendStorageOk(requestId, data);
    }

    private void handleStorageUploadFinish(String requestId, JSONObject message) throws Exception {
        String transferId = message.optString("transferId", "");
        UploadTask task;
        synchronized (storageLock) {
            task = uploadTasks.remove(transferId);
        }
        if (task == null) {
            throw new StorageError("not_found", "上传任务不存在");
        }
        try {
            task.stream.close();
        } catch (IOException ignored) {
        }
        if (task.written != task.size) {
            if (task.tempFile != null) {
                task.tempFile.delete();
            }
            throw new StorageError("io_error", "上传未完成");
        }
        if (task.targetFile.exists() && !task.targetFile.delete()) {
            task.tempFile.delete();
            throw new StorageError("io_error", "无法覆盖目标文件");
        }
        if (!task.tempFile.renameTo(task.targetFile)) {
            if (!copyFile(task.tempFile, task.targetFile)) {
                task.tempFile.delete();
                throw new StorageError("io_error", "保存上传文件失败");
            }
            task.tempFile.delete();
        }
        JSONObject data = new JSONObject();
        data.put("path", task.targetFile.getAbsolutePath());
        data.put("size", task.written);
        sendStorageOk(requestId, data);
    }

    private void cancelUploadTask(String requestId, String transferId) {
        cleanupUploadTask(transferId);
        sendStorageOk(requestId, new JSONObject());
    }

    private void cleanupUploadTask(String transferId) {
        UploadTask task;
        synchronized (storageLock) {
            task = uploadTasks.remove(transferId);
        }
        if (task != null) {
            closeUploadTask(task, true);
        }
    }

    private void closeUploadTask(UploadTask task, boolean deleteTemp) {
        if (task.stream != null) {
            try {
                task.stream.close();
            } catch (IOException ignored) {
            }
            task.stream = null;
        }
        if (deleteTemp && task.tempFile != null) {
            task.tempFile.delete();
        }
    }

    private boolean copyFile(File source, File target) {
        FileInputStream input = null;
        FileOutputStream output = null;
        try {
            input = new FileInputStream(source);
            output = new FileOutputStream(target);
            byte[] buffer = new byte[64 * 1024];
            int read;
            while ((read = input.read(buffer)) >= 0) {
                output.write(buffer, 0, read);
            }
            output.flush();
            return true;
        } catch (IOException error) {
            return false;
        } finally {
            try {
                if (input != null) {
                    input.close();
                }
            } catch (IOException ignored) {
            }
            try {
                if (output != null) {
                    output.close();
                }
            } catch (IOException ignored) {
            }
        }
    }

    private void handleStorageDownloadStart(String requestId, JSONObject message) throws Exception {
        requireStoragePermission();
        String transferId = message.optString("transferId", "");
        if (TextUtils.isEmpty(transferId)) {
            throw new StorageError("invalid_name", "缺少传输标识");
        }
        File file = resolveStoragePath(message.optString("path", ""));
        if (!file.exists()) {
            throw new StorageError("not_found", "文件不存在");
        }
        if (!file.isFile()) {
            throw new StorageError("not_found", "只能下载文件");
        }
        if (!file.canRead()) {
            throw new StorageError("access_denied", "文件不可读");
        }
        DownloadTask task = new DownloadTask();
        task.file = file;
        task.size = file.length();
        task.offset = 0;
        synchronized (storageLock) {
            DownloadTask existing = downloadTasks.remove(transferId);
            if (existing != null) {
                closeDownloadTask(existing);
            }
            try {
                task.stream = new FileInputStream(file);
            } catch (IOException error) {
                throw new StorageError("io_error", "无法读取文件");
            }
            downloadTasks.put(transferId, task);
        }
        JSONObject data = new JSONObject();
        data.put("name", file.getName());
        data.put("size", task.size);
        data.put("path", file.getAbsolutePath());
        sendStorageOk(requestId, data);
    }

    private void handleStorageDownloadChunk(String requestId, JSONObject message) throws Exception {
        String transferId = message.optString("transferId", "");
        DownloadTask task;
        synchronized (storageLock) {
            task = downloadTasks.get(transferId);
        }
        if (task == null) {
            throw new StorageError("not_found", "下载任务不存在");
        }
        long offset = message.optLong("offset", -1);
        if (offset != task.offset) {
            throw new StorageError("io_error", "下载分块偏移不一致");
        }
        int length = (int) message.optLong("length", STORAGE_CHUNK_SIZE);
        if (length <= 0) {
            length = STORAGE_CHUNK_SIZE;
        }
        length = Math.min(length, STORAGE_CHUNK_SIZE);
        JSONObject data = new JSONObject();
        if (task.offset >= task.size) {
            data.put("offset", task.offset);
            data.put("data", "");
            data.put("eof", true);
            sendStorageOk(requestId, data);
            return;
        }
        int toRead = (int) Math.min((long) length, task.size - task.offset);
        byte[] buffer = new byte[toRead];
        int read = 0;
        try {
            while (read < toRead) {
                int count = task.stream.read(buffer, read, toRead - read);
                if (count < 0) {
                    break;
                }
                read += count;
            }
        } catch (IOException error) {
            cleanupDownloadTask(transferId);
            throw new StorageError("io_error", "读取手机文件失败");
        }
        if (read <= 0) {
            data.put("offset", task.offset);
            data.put("data", "");
            data.put("eof", true);
            sendStorageOk(requestId, data);
            return;
        }
        byte[] actual = read == buffer.length ? buffer : Arrays.copyOf(buffer, read);
        task.offset += read;
        data.put("offset", task.offset);
        data.put("data", Base64.encodeToString(actual, Base64.NO_WRAP));
        data.put("eof", task.offset >= task.size);
        sendStorageOk(requestId, data);
    }

    private void closeDownloadTask(String requestId, String transferId) {
        cleanupDownloadTask(transferId);
        sendStorageOk(requestId, new JSONObject());
    }

    private void cancelDownloadTask(String requestId, String transferId) {
        cleanupDownloadTask(transferId);
        sendStorageOk(requestId, new JSONObject());
    }

    private void cleanupDownloadTask(String transferId) {
        DownloadTask task;
        synchronized (storageLock) {
            task = downloadTasks.remove(transferId);
        }
        if (task != null) {
            closeDownloadTask(task);
        }
    }

    private void closeDownloadTask(DownloadTask task) {
        if (task.stream != null) {
            try {
                task.stream.close();
            } catch (IOException ignored) {
            }
            task.stream = null;
        }
    }

    private void closeStorageTransfers() {
        synchronized (storageLock) {
            for (UploadTask task : uploadTasks.values()) {
                closeUploadTask(task, true);
            }
            uploadTasks.clear();
            for (DownloadTask task : downloadTasks.values()) {
                closeDownloadTask(task);
            }
            downloadTasks.clear();
        }
    }

    private void handleMessage(JSONObject message) throws Exception {
        String type = message.optString("type");
        if (type != null && type.startsWith("storage" + "-")) {
            handleStorageMessage(message);
            return;
        }
        if ("welcome".equals(type)) {
            JSONObject desktop = message.optJSONObject("desktop");
            if (desktop != null) {
                desktopName = desktop.optString("name", "Echo") + " v" + desktop.optString("version", "");
            } else {
                desktopName = "Echo";
            }
            // 配对 / 鉴权成功：保存会话令牌（后续连接免确认），重置重连退避
            String token = message.optString("token", "");
            if (!TextUtils.isEmpty(token)) {
                saveSessionToken(token);
            }
            String apkVersion = message.optString("apkVersion", "");
            if (!TextUtils.isEmpty(apkVersion)) {
                availableApkVersion = apkVersion;
            }
            pairRejected = false;
            desktopDisconnected = false;
            manualReconnect = false;
            reconnectAttempt = 0;
            connected = true;
            hasConnected = true;
            cancelPendingReconnect();
            updateRetryButton();
            renderUpdateNotice();
            postStatus("已连接 " + desktopName);
        } else if ("pair-pending".equals(type)) {
            // 首次连接：等待用户在电脑端点击「允许并连接」
            connected = false;
            updateRetryButton();
            postStatus("等待电脑端确认连接…请在电脑上点击「允许并连接」");
        } else if ("pair-rejected".equals(type)) {
            pairRejected = true;
            connected = false;
            updateRetryButton();
            // 电脑端拒绝或超时：清除旧令牌，等待用户点击「连接电脑」重试
            clearSessionToken();
            final String text = "电脑端已拒绝连接或确认超时，请点击「连接电脑」重试";
            postStatus("电脑端已拒绝连接，请点击「连接电脑」重试");
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, text, Toast.LENGTH_LONG).show();
                }
            });
        } else if ("disconnect".equals(type)) {
            // 电脑端用户主动断开：等待用户点击「连接电脑」或在电脑端重新连接
            if (message.optBoolean("revoke", false)) {
                // 电脑端已撤销配对：同步清除本地旧令牌，下次连接必须重新确认
                clearSessionToken();
            }
            desktopDisconnected = true;
            pairRejected = false;
            connected = false;
            updateRetryButton();
            cancelPendingReconnect();
            final String text = "电脑端已断开连接，点击「连接电脑」可重新连接";
            postStatus("电脑端已断开连接，请点击「连接电脑」");
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, text, Toast.LENGTH_LONG).show();
                }
            });
        } else if ("icon-request".equals(type)) {
            JSONArray requested = message.optJSONArray("apps");
            if (requested != null) {
                final List<String> ids = new ArrayList<String>();
                for (int i = 0; i < requested.length(); i += 1) {
                    String pkg = requested.optString(i);
                    if (!TextUtils.isEmpty(pkg)) {
                        ids.add(pkg);
                    }
                }
                if (!ids.isEmpty()) {
                    // 图标读取 / 编码可能较慢，放到独立线程避免阻塞会话消息读取
                    new Thread(new Runnable() {
                        @Override
                        public void run() {
                            sendIcons(ids);
                        }
                    }).start();
                }
            }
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
        } else if ("ping".equals(type)) {
            // 电脑端 ping 探测：原样带回时间戳
            try {
                JSONObject pong = new JSONObject();
                pong.put("type", "pong");
                pong.put("t", message.optLong("t", 0));
                send(pong);
            } catch (Exception ignored) {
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

    private boolean readCharging() {
        try {
            Intent intent = registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
            if (intent != null) {
                int plugged = intent.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0);
                int status = intent.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
                if (plugged != 0 || status == BatteryManager.BATTERY_STATUS_CHARGING) {
                    return true;
                }
            }
        } catch (Exception ignored) {
        }
        return false;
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

    /** 电脑端携带的 APK 版本高于当前版本时显示「发现新版本」提示，不依赖 ADB 连接 */
    private void renderUpdateNotice() {
        final String target = availableApkVersion;
        final boolean hasUpdate = !TextUtils.isEmpty(target)
                && !TextUtils.isEmpty(appVersion)
                && compareVersion(target, appVersion) > 0;
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (updateCard == null || updateTitle == null || updateHint == null) {
                    return;
                }
                if (!hasUpdate) {
                    updateCard.setVisibility(View.GONE);
                    return;
                }
                updateCard.setVisibility(View.VISIBLE);
                updateTitle.setText("发现新版本 v" + target);
                if (wirelessDebuggingEnabled && connected) {
                    updateHint.setText("当前 v" + appVersion
                            + " · 电脑端正在自动更新手机 App，请稍候。");
                } else if (wirelessDebuggingEnabled) {
                    updateHint.setText("当前 v" + appVersion + " · 连接电脑后会自动更新手机 App。");
                } else {
                    updateHint.setText("当前 v" + appVersion
                            + " · 开启无线调试后电脑端会自动更新手机 App，无需手动下载。");
                }
            }
        });
    }

    /**
     * 读取开发者选项总开关。
     * Android 17（API 37+）起系统会对普通第三方应用将 DEVELOPMENT_SETTINGS_ENABLED 脱敏为 0，
     * 此时返回未知，不能据此断言开发者选项已关闭。
     */
    private int readDeveloperOptionsState() {
        int value = 0;
        try {
            value = Settings.Global.getInt(
                    getContentResolver(), Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 0);
        } catch (Exception ignored) {
            value = 0;
        }
        if (value != 0) {
            return SETTING_STATE_ON;
        }
        if (Build.VERSION.SDK_INT >= ANDROID_17_API_LEVEL) {
            return SETTING_STATE_UNKNOWN;
        }
        return SETTING_STATE_OFF;
    }

    /** 读取系统无线调试开关（Android 11+ 为 adb_wifi_enabled）；Android 17+ 的 0 可能来自脱敏 */
    private int readWirelessDebuggingState() {
        if (developerOptionsState == SETTING_STATE_OFF) {
            return SETTING_STATE_OFF;
        }
        int value = 0;
        try {
            value = Settings.Global.getInt(getContentResolver(), "adb_wifi_enabled", 0);
        } catch (Exception ignored) {
            value = 0;
        }
        if (value != 0) {
            return SETTING_STATE_ON;
        }
        if (Build.VERSION.SDK_INT >= ANDROID_17_API_LEVEL) {
            return SETTING_STATE_UNKNOWN;
        }
        return SETTING_STATE_OFF;
    }

    private boolean isDeveloperOptionsEnabled() {
        return developerOptionsState == SETTING_STATE_ON;
    }

    private boolean isWirelessDebuggingEnabled() {
        return wirelessDebuggingState == SETTING_STATE_ON;
    }

    /** 监听系统设置变化，停留在手机端或分屏时也能即时刷新无线调试状态 */
    private void registerWirelessSettingsObserver() {
        if (wirelessSettingsObserver != null) {
            return;
        }
        wirelessSettingsObserver = new ContentObserver(mainHandler) {
            @Override
            public void onChange(boolean selfChange) {
                refreshWirelessDebuggingState();
            }
        };
        try {
            getContentResolver().registerContentObserver(
                    Settings.Global.getUriFor(Settings.Global.DEVELOPMENT_SETTINGS_ENABLED),
                    false, wirelessSettingsObserver);
            getContentResolver().registerContentObserver(
                    Settings.Global.getUriFor("adb_wifi_enabled"),
                    false, wirelessSettingsObserver);
        } catch (Exception ignored) {
        }
    }

    /** 刷新手机端无线调试提示与按钮文案（从系统设置返回时自动更新） */
    private void refreshWirelessDebuggingState() {
        developerOptionsState = readDeveloperOptionsState();
        wirelessDebuggingState = readWirelessDebuggingState();
        developerOptionsEnabled = isDeveloperOptionsEnabled();
        wirelessDebuggingEnabled = isWirelessDebuggingEnabled();
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (wirelessCard == null || wirelessTitle == null || wirelessHint == null
                        || wirelessSettingsButton == null) {
                    return;
                }
                if (wirelessDebuggingEnabled) {
                    wirelessCard.setBackground(rounded(SOFT_SUCCESS, 12, 0));
                    wirelessTitle.setTextColor(SUCCESS);
                    wirelessTitle.setText("手机无线调试已开启");
                    wirelessHint.setText("电脑端会自动连接并可以投屏；如电脑端暂未连上，稍等几秒即可。");
                    wirelessSettingsButton.setText("查看无线调试设置");
                } else if (developerOptionsState == SETTING_STATE_OFF) {
                    wirelessCard.setBackground(rounded(SOFT_WARNING, 12, 0));
                    wirelessTitle.setTextColor(WARNING);
                    wirelessTitle.setText("需要先开启开发者选项");
                    wirelessHint.setText(
                            "请在「设置 → 我的设备 → 全部参数与信息」连续点击「OS 版本」7 次开启开发者选项；开启后再进入「更多设置 → 开发者选项 → 无线调试」打开无线调试开关。");
                    wirelessSettingsButton.setText("前往开启开发者选项");
                } else if (wirelessDebuggingState == SETTING_STATE_OFF) {
                    wirelessCard.setBackground(rounded(SOFT_WARNING, 12, 0));
                    wirelessTitle.setTextColor(WARNING);
                    wirelessTitle.setText("投屏需要开启手机无线调试");
                    wirelessHint.setText(
                            "在「设置 → 更多设置 → 开发者选项 → 无线调试」中打开开关；开启后电脑端会自动连接。");
                    wirelessSettingsButton.setText("前往无线调试设置");
                } else {
                    // Android 17+ 系统脱敏：读不到真实开关，不能直接断言无线调试未开启
                    wirelessCard.setBackground(rounded(SOFT_ACCENT, 12, 0));
                    wirelessTitle.setTextColor(ACCENT);
                    wirelessTitle.setText("请确认手机无线调试已开启");
                    wirelessHint.setText(
                            "Android 17 起系统不再向应用提供无线调试开关状态。如你已打开「开发者选项 → 无线调试」，请保持手机与电脑连接同一 Wi-Fi，电脑端会自动连接；尚未开启时可点下方按钮查看。");
                    wirelessSettingsButton.setText("查看开发者选项");
                }
            }
        });
        renderUpdateNotice();
    }

    /** 打开手机系统的无线调试设置页；无法确认可用时先进入开发者选项，避免系统提示请先启用开发者选项 */
    private void openWirelessDebuggingSettings() {
        if (developerOptionsState == SETTING_STATE_OFF) {
            openDeveloperOptionsSettings();
            return;
        }
        if (developerOptionsState == SETTING_STATE_UNKNOWN
                && wirelessDebuggingState == SETTING_STATE_UNKNOWN) {
            openDeveloperOptionsSettings();
            return;
        }
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                Intent intent = new Intent(ACTION_WIRELESS_DEBUGGING_SETTINGS);
                startActivity(intent);
                return;
            } catch (Exception ignored) {
            }
        }
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS));
            if (Build.VERSION.SDK_INT < 30) {
                Toast.makeText(this, "当前系统不支持直接打开无线调试，请在开发者选项中手动开启",
                        Toast.LENGTH_LONG).show();
            }
            return;
        } catch (Exception ignored) {
        }
        try {
            startActivity(new Intent(Settings.ACTION_SETTINGS));
            Toast.makeText(this,
                    "请进入「更多设置 → 开发者选项 → 无线调试」开启；如无开发者选项，请先在「我的设备 → 全部参数与信息」连续点击「OS 版本」7 次",
                    Toast.LENGTH_LONG).show();
        } catch (Exception ignored) {
        }
    }

    /** 未开启开发者选项时先打开开发者选项设置页，无法直达时回退到设备信息页并提示连续点击版本号 */
    private void openDeveloperOptionsSettings() {
        try {
            startActivity(new Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS));
            Toast.makeText(this,
                    "请在「开发者选项 → 无线调试」确认已打开开关；如没有开发者选项，请先在设备信息页连续点击「OS 版本」7 次开启",
                    Toast.LENGTH_LONG).show();
            return;
        } catch (Exception ignored) {
        }
        try {
            startActivity(new Intent(Settings.ACTION_DEVICE_INFO_SETTINGS));
            Toast.makeText(this,
                    "请在「全部参数与信息」连续点击「OS 版本」7 次开启开发者选项，再进入「开发者选项 → 无线调试」",
                    Toast.LENGTH_LONG).show();
        } catch (Exception ignored) {
            try {
                startActivity(new Intent(Settings.ACTION_SETTINGS));
            } catch (Exception ignoredAgain) {
            }
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        refreshWirelessDebuggingState();
    }

    /** 已连接时显示「断开连接」、隐藏「连接电脑」；断开 / 等待确认时相反 */
    private void updateRetryButton() {
        final boolean showRetry = !connected;
        final boolean showDisconnect = connected;
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (retryButton != null) {
                    retryButton.setVisibility(showRetry ? View.VISIBLE : View.GONE);
                }
                if (disconnectButton != null) {
                    disconnectButton.setVisibility(showDisconnect ? View.VISIBLE : View.GONE);
                }
                updateStatusDot();
            }
        });
        renderUpdateNotice();
    }

    /** 手机端主动断开连接：通知电脑端清理会话与 ADB 保活并暂停自动重连，等待用户点击「重新连接」 */
    private void disconnectFromPhone() {
        if (!connected) {
            return;
        }
        desktopDisconnected = true;
        pairRejected = false;
        manualReconnect = false;
        cancelPendingReconnect();
        final JSONObject message = new JSONObject();
        try {
            message.put("type", "disconnect");
            message.put("source", "phone");
            message.put("message", "手机端已断开连接");
        } catch (Exception ignored) {
        }
        // 按钮回调运行在主线程：Android 禁止在主线程做网络读写，直接 send 会抛
        // NetworkOnMainThreadException 被吞掉，导致电脑端收不到断开消息、仍显示已连接。
        new Thread(new Runnable() {
            @Override
            public void run() {
                send(message);
                // 确保断开消息已写入并刷新后再关闭连接，让电脑端先处理 disconnect 消息
                try {
                    Thread.sleep(30);
                } catch (InterruptedException ignored) {
                }
                closeSocket();
                postStatus("已断开连接，点击「连接电脑」可重新连接");
            }
        }).start();
    }

    /** 状态圆点：已连接为绿色，需要用户处理为琥珀色，搜索 / 等待中为灰色 */
    private void updateStatusDot() {
        if (statusDot == null) {
            return;
        }
        int color = DOT_IDLE;
        if (connected) {
            color = DOT_CONNECTED;
        } else if (pairRejected || desktopDisconnected) {
            color = DOT_ATTENTION;
        }
        statusDot.setBackground(rounded(color, 4, 0));
    }

    private void postStatus(final String text) {
        statusValue = text;
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (statusText != null) {
                    statusText.setText(text);
                }
                updateStatusDot();
                renderDetail();
            }
        });
    }

    private void renderDetail() {
        if (detailText == null) {
            return;
        }
        detailText.setText(deviceName + " · " + deviceOs);
    }

    private void renderCasting() {
        List<String> names = new ArrayList<String>();
        for (AppEntry app : installedApps) {
            if (casting.contains(app.pkg)) {
                names.add(app.label);
            }
        }
        if (names.isEmpty()) {
            castingText.setTextColor(MUTED);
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
        castingText.setTextColor(ACCENT);
        castingText.setText(builder.toString());
    }

    @Override
    protected void onDestroy() {
        running = false;
        if (wirelessSettingsObserver != null) {
            try {
                getContentResolver().unregisterContentObserver(wirelessSettingsObserver);
            } catch (Exception ignored) {
            }
            wirelessSettingsObserver = null;
        }
        mainHandler.removeCallbacks(refreshAppsRunnable);
        try {
            unregisterReceiver(packageChangeReceiver);
        } catch (Exception ignored) {
        }
        cancelPendingReconnect();
        closeSocket();
        stopKeepAliveService();
        if (udpRef != null) {
            try {
                udpRef.close();
            } catch (Exception ignored) {
            }
        }
        WifiManager.MulticastLock lock = multicastLock;
        multicastLock = null;
        if (lock != null) {
            try {
                lock.release();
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
