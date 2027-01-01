package com.echo.phone;

import android.Manifest;
import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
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
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.TextUtils;
import android.text.TextWatcher;
import android.util.Base64;
import android.util.DisplayMetrics;
import android.util.TypedValue;
import android.view.DisplayCutout;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.widget.BaseAdapter;
import android.widget.Button;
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
    private static final int SOFT_WARN = 0xFFFEF6E7;
    private static final int WARN_TEXT = 0xFFB45309;
    private static final int DOT_CONNECTED = 0xFF22C55E;
    private static final int DOT_ATTENTION = 0xFFF59E0B;
    private static final int DOT_IDLE = 0xFF94A3B8;
    private static final String PREFS_NAME = "echo_pairing";
    private static final String PREF_TOKEN = "session_token";
    private static final String TLS_STORE_PASSWORD = "echo-tls";
    private static final int ICON_BATCH_COUNT = 20;
    private static final int ICON_BATCH_BYTES = 200 * 1024;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Object sendLock = new Object();
    private final Set<String> casting = Collections.synchronizedSet(new HashSet<String>());

    private String deviceId;
    private String deviceName;
    // 原始认证机型代码（如 2509FPN0BC），与市场名分别上报，供电脑端匹配 ADB 设备
    private String deviceModel;
    private String deviceOs;
    private String resolution;
    // 当前安装的 App 版本号（取自 AndroidManifest versionName），用于界面展示与检查更新
    private String appVersion = "";
    // 配对成功后桌面端签发的会话令牌（持久化在 SharedPreferences，后续连接免确认）
    private String sessionToken = "";
    // 电脑端拒绝了连接请求：暂停自动重连，等待用户点击「重新连接」
    private volatile boolean pairRejected = false;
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
    private volatile int reconnectAttempt = 0;
    private volatile Runnable pendingReconnect;
    // 是否已完成握手（已连接时隐藏手机端「重新连接」按钮，避免误触断开正常连接）
    private volatile boolean connected = false;
    // 是否曾成功连接过电脑（用于区分「首次搜索电脑」与「电脑端断开后等待重连」的文案）
    private volatile boolean hasConnected = false;
    private Button retryButton;

    private TextView statusText;
    private View statusDot;
    private TextView detailText;
    private TextView castingText;
    private TextView updateText;
    private TextView appsTitle;
    private AppAdapter adapter;
    private LinearLayout rootView;
    // 旋转 / 重建界面时保留的界面状态
    private String statusValue = "正在搜索电脑…";
    private String updateMessage = "";
    // 有新版本时可点击的 APK 下载地址与对应版本号
    private volatile String updateUrl = "";
    private volatile String updateVersion = "";
    // 等待用户授予「安装未知应用」权限后继续下载的更新
    private volatile String pendingUpdateUrl = "";
    private volatile String pendingUpdateVersion = "";
    private volatile boolean downloadingUpdate = false;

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
                        if (adapter != null) {
                            adapter.setItems(apps);
                        }
                        if (appsTitle != null) {
                            appsTitle.setText("手机上的 App（" + apps.size() + "）");
                        }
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
        if (adapter != null) {
            adapter.setItems(installedApps);
        }
        if (appsTitle != null) {
            appsTitle.setText("手机上的 App（" + installedApps.size() + "）");
        }
        if (statusText != null) {
            statusText.setText(statusValue);
        }
        if (updateText != null && !TextUtils.isEmpty(updateMessage)) {
            updateText.setText(updateMessage);
            updateText.setVisibility(View.VISIBLE);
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
        boolean landscape =
                getResources().getConfiguration().orientation == Configuration.ORIENTATION_LANDSCAPE;

        // 顶部标题栏：品牌信息 + 低干扰的检查更新入口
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

        // 检查更新：描边文字按钮，视觉上保持克制
        Button upgradeButton = new Button(this);
        upgradeButton.setText("检查更新");
        upgradeButton.setTextColor(MUTED);
        upgradeButton.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11);
        upgradeButton.setAllCaps(false);
        upgradeButton.setBackground(rounded(Color.WHITE, 10, LINE));
        upgradeButton.setPadding(dp(10), dp(5), dp(10), dp(5));
        upgradeButton.setMinWidth(0);
        upgradeButton.setMinimumWidth(0);
        upgradeButton.setMinHeight(0);
        upgradeButton.setMinimumHeight(0);
        upgradeButton.setElevation(0);
        upgradeButton.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                checkForUpgrade();
            }
        });
        LinearLayout.LayoutParams upgradeParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        upgradeParams.leftMargin = dp(10);
        header.addView(upgradeButton, upgradeParams);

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

        // 新版本提示：仅在发现新版本或更新过程中出现，使用柔和的提示条
        updateText = new TextView(this);
        updateText.setTextColor(WARN_TEXT);
        updateText.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        updateText.setBackground(rounded(SOFT_WARN, 10, 0));
        updateText.setPadding(dp(10), dp(8), dp(10), dp(8));
        updateText.setVisibility(View.GONE);
        updateText.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                String url = updateUrl;
                if (!TextUtils.isEmpty(url)) {
                    startUpdate(url, updateVersion);
                }
            }
        });
        LinearLayout.LayoutParams updateParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        updateParams.topMargin = dp(8);
        statusCard.addView(updateText, updateParams);

        // 重新连接：断开 / 等待确认时显示，作为状态卡片内的次要操作
        retryButton = new Button(this);
        retryButton.setText("重新连接");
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
                reconnectAttempt = 0;
                cancelPendingReconnect();
                String host = lastHost;
                if (TextUtils.isEmpty(host)) {
                    postStatus("正在搜索电脑…");
                    return;
                }
                connectTo(host, lastPort, false);
            }
        });
        LinearLayout.LayoutParams retryParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        retryParams.topMargin = dp(12);
        statusCard.addView(retryButton, retryParams);
        updateRetryButton();

        // 应用列表标题
        appsTitle = new TextView(this);
        appsTitle.setText("手机上的 App（加载中…）");
        appsTitle.setTextColor(MUTED);
        appsTitle.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        appsTitle.getPaint().setFakeBoldText(true);
        appsTitle.setPadding(dp(4), dp(18), 0, dp(8));

        // 应用列表
        ListView listView = new ListView(this);
        listView.setDivider(null);
        listView.setDividerHeight(dp(8));
        listView.setClipToPadding(false);
        listView.setPadding(0, 0, 0, dp(4));
        listView.setVerticalScrollBarEnabled(false);
        listView.setOverScrollMode(View.OVER_SCROLL_NEVER);
        adapter = new AppAdapter();
        listView.setAdapter(adapter);

        if (landscape) {
            // 横屏：左侧连接状态，右侧应用列表
            root.setOrientation(LinearLayout.HORIZONTAL);
            LinearLayout left = new LinearLayout(this);
            left.setOrientation(LinearLayout.VERTICAL);
            left.setPadding(0, 0, dp(8), 0);
            left.addView(header);
            left.addView(statusCard, cardParams);
            LinearLayout right = new LinearLayout(this);
            right.setOrientation(LinearLayout.VERTICAL);
            right.setPadding(dp(8), 0, 0, 0);
            right.addView(appsTitle);
            right.addView(listView, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
            root.addView(left, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
            root.addView(right, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f));
        } else {
            root.setOrientation(LinearLayout.VERTICAL);
            root.addView(header);
            root.addView(statusCard, cardParams);
            root.addView(appsTitle);
            root.addView(listView, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        }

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

    static class AppEntry {
        String label;
        String pkg;
        // 应用图标版本（PackageInfo.lastUpdateTime），桌面端据此判断本地缓存是否仍有效
        long iconVersion;
        // 仅用于本机列表展示，按需加载
        Drawable drawable;
        // 应用图标的 PNG data URL（按需生成并缓存到本机 cacheDir/icons）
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
                entry.iconVersion = pm.getPackageInfo(pkg, 0).lastUpdateTime;
            } catch (Exception ignored) {
                entry.iconVersion = 0;
            }
            // 图标不再在启动时全量加载 / 编码，仅在列表展示或电脑端请求时按需读取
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
            row.setBackground(rounded(Color.WHITE, 14, LINE));
            row.setPadding(dp(12), dp(10), dp(12), dp(10));

            ImageView icon = new ImageView(MainActivity.this);
            if (entry.drawable == null) {
                try {
                    entry.drawable = getPackageManager().getApplicationIcon(entry.pkg);
                } catch (Exception ignored) {
                    // 无图标时留空
                }
            }
            if (entry.drawable != null) {
                icon.setImageDrawable(entry.drawable);
            }
            row.addView(icon, new LinearLayout.LayoutParams(dp(38), dp(38)));

            LinearLayout texts = new LinearLayout(MainActivity.this);
            texts.setOrientation(LinearLayout.VERTICAL);
            texts.setPadding(dp(12), 0, dp(6), 0);
            TextView label = new TextView(MainActivity.this);
            label.setText(entry.label);
            label.setTextColor(TEXT);
            label.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
            label.getPaint().setFakeBoldText(true);
            label.setSingleLine(true);
            label.setEllipsize(TextUtils.TruncateAt.END);
            TextView pkg = new TextView(MainActivity.this);
            pkg.setText(entry.pkg);
            pkg.setTextColor(MUTED);
            pkg.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
            pkg.setSingleLine(true);
            pkg.setEllipsize(TextUtils.TruncateAt.END);
            pkg.setPadding(0, dp(2), 0, 0);
            texts.addView(label);
            texts.addView(pkg);
            row.addView(texts, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));

            if (casting.contains(entry.pkg)) {
                TextView badge = new TextView(MainActivity.this);
                badge.setText("投屏中");
                badge.setTextColor(ACCENT);
                badge.setTextSize(TypedValue.COMPLEX_UNIT_SP, 10);
                badge.getPaint().setFakeBoldText(true);
                badge.setBackground(rounded(SOFT_ACCENT, 8, 0));
                badge.setPadding(dp(8), dp(4), dp(8), dp(4));
                row.addView(badge);
            }
            return row;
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
                                            connectTo(host, port, true);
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

    /** 电脑端拒绝 / 主动断开后暂停自动重连，等待用户手动点击「重新连接」 */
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
                    // 连接失败或握手失败：按指数退避安排下一次重连
                    if (running && !isReconnectPaused()) {
                        scheduleReconnect();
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
        postStatus(hasConnected ? "电脑端已断开，正在等待重新连接…" : "正在搜索电脑…");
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
                            adapter.refreshCasting();
                            renderCasting();
                        }
                    });
                    if (desktopDisconnected) {
                        postStatus("电脑端已断开连接，请点击「重新连接」");
                    } else if (pairRejected) {
                        postStatus("电脑端已拒绝连接，请点击「重新连接」重试");
                    } else {
                        scheduleReconnect();
                    }
                }
            }
        }
    }

    private void closeSocket() {
        connected = false;
        updateRetryButton();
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
            device.put("connection", "wifi");
            hello.put("device", device);
            // 仅上报 App 元数据与图标版本；图标由电脑端按需发起 icon-request 后再传输
            hello.put("apps", buildAppsJson());
            if (!TextUtils.isEmpty(sessionToken)) {
                hello.put("token", sessionToken);
            }
            hello.put("battery", readBattery());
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

    private void handleMessage(JSONObject message) throws Exception {
        String type = message.optString("type");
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
            pairRejected = false;
            desktopDisconnected = false;
            reconnectAttempt = 0;
            connected = true;
            hasConnected = true;
            cancelPendingReconnect();
            updateRetryButton();
            postStatus("已连接 " + desktopName);
            checkUpdate(message.optString("apkVersion", ""));
        } else if ("pair-pending".equals(type)) {
            // 首次连接：等待用户在电脑端点击「允许并连接」
            connected = false;
            updateRetryButton();
            postStatus("等待电脑端确认连接…请在电脑上点击「允许并连接」");
        } else if ("pair-rejected".equals(type)) {
            pairRejected = true;
            connected = false;
            updateRetryButton();
            // 电脑端拒绝或超时：清除旧令牌，等待用户点击「重新连接」重试
            clearSessionToken();
            final String text = "电脑端已拒绝连接或确认超时，请点击「重新连接」重试";
            postStatus("电脑端已拒绝连接，请点击「重新连接」重试");
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    Toast.makeText(MainActivity.this, text, Toast.LENGTH_LONG).show();
                }
            });
        } else if ("disconnect".equals(type)) {
            // 电脑端用户主动断开：暂停自动重连，等待用户点击「重新连接」或在电脑端重新连接
            desktopDisconnected = true;
            pairRejected = false;
            connected = false;
            updateRetryButton();
            cancelPendingReconnect();
            final String text = "电脑端已断开连接，点击「重新连接」可重新连接";
            postStatus("电脑端已断开连接，请点击「重新连接」");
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

    /** 电脑端携带的 APK 版本更新时，在状态卡片提示并支持点击下载 */
    private void checkUpdate(final String remoteVersion) {
        if (TextUtils.isEmpty(remoteVersion)
                || TextUtils.isEmpty(appVersion)
                || compareVersion(remoteVersion, appVersion) <= 0) {
            mainHandler.post(new Runnable() {
                @Override
                public void run() {
                    updateUrl = "";
                    updateVersion = "";
                    updateMessage = "";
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
        final String text = "发现新版本 v" + remoteVersion + " · 点击更新";
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                updateUrl = url;
                updateVersion = remoteVersion;
                updateMessage = text;
                updateText.setText(text);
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
                            updateVersion = remoteVersion;
                            updateMessage = "发现新版本 v" + remoteVersion + " · 点击更新";
                            updateText.setText(updateMessage);
                            updateText.setVisibility(View.VISIBLE);
                            startUpdate(downloadUrl, remoteVersion);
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

    /** 开始更新：确认「安装未知应用」权限后，在 App 内下载 APK 并拉起系统安装程序 */
    private void startUpdate(final String url, final String version) {
        if (TextUtils.isEmpty(url)) {
            return;
        }
        if (downloadingUpdate) {
            Toast.makeText(this, "正在下载更新，请稍候…", Toast.LENGTH_SHORT).show();
            return;
        }
        if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
            pendingUpdateUrl = url;
            pendingUpdateVersion = version;
            Toast.makeText(this, "请允许 Echo 安装未知应用，返回后将自动下载更新", Toast.LENGTH_LONG).show();
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        Uri.parse("package:" + getPackageName())));
            } catch (Exception e) {
                pendingUpdateUrl = "";
                pendingUpdateVersion = "";
                Toast.makeText(this, "无法打开安装权限设置，请手动允许后重试", Toast.LENGTH_LONG).show();
            }
            return;
        }
        downloadUpdate(url, version);
    }

    private void showUpdateMessage(final String text) {
        updateMessage = text;
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (updateText != null) {
                    updateText.setText(text);
                    updateText.setVisibility(View.VISIBLE);
                }
            }
        });
    }

    /** 在 App 内下载最新 APK 到私有目录（不走浏览器），完成后调用系统安装界面覆盖安装 */
    private void downloadUpdate(final String url, final String version) {
        if (downloadingUpdate) {
            return;
        }
        downloadingUpdate = true;
        showUpdateMessage("正在下载更新 v" + version + "…");
        Toast.makeText(this, "开始下载更新 v" + version, Toast.LENGTH_SHORT).show();
        new Thread(new Runnable() {
            @Override
            public void run() {
                HttpURLConnection connection = null;
                InputStream in = null;
                FileOutputStream out = null;
                final File dir = new File(getFilesDir(), "updates");
                final File target = new File(dir, "echo-update.apk");
                final File temp = new File(dir, "echo-update.apk.part");
                try {
                    if (!dir.exists() && !dir.mkdirs()) {
                        throw new IOException("无法创建更新目录");
                    }
                    URL downloadUrl = new URL(url);
                    connection = (HttpURLConnection) downloadUrl.openConnection();
                    connection.setConnectTimeout(5000);
                    connection.setReadTimeout(30000);
                    connection.setRequestMethod("GET");
                    connection.setInstanceFollowRedirects(true);
                    int code = connection.getResponseCode();
                    if (code != 200) {
                        throw new IOException("HTTP " + code);
                    }
                    long total = connection.getContentLength();
                    in = connection.getInputStream();
                    out = new FileOutputStream(temp);
                    byte[] buffer = new byte[16 * 1024];
                    long downloaded = 0;
                    long lastProgressAt = 0;
                    int read;
                    while ((read = in.read(buffer)) != -1) {
                        out.write(buffer, 0, read);
                        downloaded += read;
                        long now = System.currentTimeMillis();
                        if (now - lastProgressAt > 300) {
                            lastProgressAt = now;
                            if (total > 0) {
                                final int percent = (int) Math.min(100, downloaded * 100 / total);
                                showUpdateMessage("正在下载更新 v" + version + "… " + percent + "%");
                            } else {
                                showUpdateMessage("正在下载更新 v" + version + "… "
                                        + (downloaded / 1024) + " KB");
                            }
                        }
                    }
                    out.flush();
                    out.close();
                    out = null;
                    in.close();
                    in = null;
                    if (downloaded <= 0) {
                        throw new IOException("安装包为空");
                    }
                    if (target.exists() && !target.delete()) {
                        throw new IOException("无法覆盖旧安装包");
                    }
                    if (!temp.renameTo(target)) {
                        throw new IOException("保存安装包失败");
                    }
                    downloadingUpdate = false;
                    showUpdateMessage("更新 v" + version + " 下载完成，正在打开安装界面…");
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            installDownloadedApk(target);
                        }
                    });
                } catch (final Exception e) {
                    if (temp.exists()) {
                        temp.delete();
                    }
                    downloadingUpdate = false;
                    final String reason = TextUtils.isEmpty(e.getMessage()) ? "网络异常" : e.getMessage();
                    showUpdateMessage("更新下载失败（" + reason + "），点击重试");
                    mainHandler.post(new Runnable() {
                        @Override
                        public void run() {
                            Toast.makeText(MainActivity.this,
                                    "更新下载失败：" + reason, Toast.LENGTH_LONG).show();
                        }
                    });
                } finally {
                    try {
                        if (out != null) {
                            out.close();
                        }
                    } catch (Exception ignored) {
                    }
                    try {
                        if (in != null) {
                            in.close();
                        }
                    } catch (Exception ignored) {
                    }
                    if (connection != null) {
                        connection.disconnect();
                    }
                }
            }
        }).start();
    }

    /** 通过 UpdateFileProvider 把私有目录里的 APK 授权给系统安装程序读取并拉起安装界面 */
    private void installDownloadedApk(final File apk) {
        if (!apk.exists()) {
            showUpdateMessage("安装包不存在，请点击重试");
            return;
        }
        try {
            Uri uri = new Uri.Builder()
                    .scheme("content")
                    .authority(UpdateFileProvider.authority(this))
                    .appendPath(apk.getName())
                    .build();
            Intent intent = new Intent(Intent.ACTION_VIEW);
            intent.setDataAndType(uri, "application/vnd.android.package-archive");
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(intent);
            Toast.makeText(this, "请在系统安装界面点击「安装」完成更新", Toast.LENGTH_LONG).show();
        } catch (Exception e) {
            showUpdateMessage("无法打开安装界面，请确认已允许 Echo 安装未知应用");
            Toast.makeText(this, "无法打开安装界面：" + e.getMessage(), Toast.LENGTH_LONG).show();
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

    /** 已连接时隐藏「重新连接」按钮，避免误触断开当前连接；断开 / 等待确认时恢复显示 */
    private void updateRetryButton() {
        final boolean show = !connected;
        mainHandler.post(new Runnable() {
            @Override
            public void run() {
                if (retryButton != null) {
                    retryButton.setVisibility(show ? View.VISIBLE : View.GONE);
                }
                updateStatusDot();
            }
        });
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
    protected void onResume() {
        super.onResume();
        if (TextUtils.isEmpty(pendingUpdateUrl)) {
            return;
        }
        String url = pendingUpdateUrl;
        String version = pendingUpdateVersion;
        pendingUpdateUrl = "";
        pendingUpdateVersion = "";
        if (Build.VERSION.SDK_INT < 26 || getPackageManager().canRequestPackageInstalls()) {
            downloadUpdate(url, version);
        } else {
            Toast.makeText(this, "未授予安装权限，请点击更新后允许 Echo 安装应用", Toast.LENGTH_LONG).show();
        }
    }

    @Override
    protected void onDestroy() {
        running = false;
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
