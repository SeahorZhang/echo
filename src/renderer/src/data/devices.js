// 可投屏的 App 目录（演示数据，接入真实协议后替换为从手机端拉取的已安装应用列表）
export const APP_CATALOG = [
  { id: 'douyin', name: '抖音', category: '短视频', tone: 'from-neutral-800 to-neutral-950' },
  { id: 'wechat', name: '微信', category: '即时通讯', tone: 'from-emerald-500 to-green-600' },
  { id: 'xiaohongshu', name: '小红书', category: '生活社区', tone: 'from-rose-500 to-red-600' },
  { id: 'bilibili', name: '哔哩哔哩', category: '视频社区', tone: 'from-pink-500 to-rose-500' },
  { id: 'wangzhe', name: '王者荣耀', category: '游戏', tone: 'from-amber-500 to-orange-600' },
  { id: 'taobao', name: '淘宝', category: '购物', tone: 'from-orange-500 to-red-500' },
  { id: 'amap', name: '高德地图', category: '出行导航', tone: 'from-sky-500 to-blue-600' },
  { id: 'music', name: '网易云音乐', category: '音乐', tone: 'from-red-500 to-rose-600' },
  { id: 'photos', name: '相册', category: '系统工具', tone: 'from-indigo-400 to-violet-500' },
  { id: 'notes', name: '备忘录', category: '效率办公', tone: 'from-yellow-400 to-amber-500' },
  { id: 'dingtalk', name: '钉钉', category: '效率办公', tone: 'from-blue-500 to-indigo-600' },
  { id: 'settings', name: '设置', category: '系统工具', tone: 'from-slate-500 to-slate-700' },
];

const appById = (id) => APP_CATALOG.find((app) => app.id === id);
const appsByIds = (ids) => ids.map(appById).filter(Boolean);

// 演示数据，接入真实投屏协议后替换为设备发现 / 连接结果
// 每台手机可同时投屏多个 App，apps 为当前正在投屏的 App 列表
export const INITIAL_DEVICES = [
  {
    id: 'd1',
    name: 'iPhone 15 Pro',
    os: 'iOS 17.5',
    connection: 'usb',
    status: 'connected',
    battery: 82,
    resolution: '1179 × 2556',
    fps: 60,
    latency: '18 ms',
    apps: appsByIds(['douyin', 'bilibili']),
  },
  {
    id: 'd2',
    name: 'Xiaomi 14',
    os: 'Android 14',
    connection: 'wifi',
    status: 'connected',
    battery: 64,
    resolution: '1200 × 2670',
    fps: 60,
    latency: '32 ms',
    apps: appsByIds(['wechat', 'xiaohongshu', 'wangzhe']),
  },
  {
    id: 'd3',
    name: 'HUAWEI Mate 60',
    os: 'HarmonyOS 4.2',
    connection: 'wifi',
    status: 'connecting',
    battery: 76,
    resolution: '1216 × 2688',
    fps: 60,
    latency: '—',
    apps: [],
  },
];

export const INITIAL_DISCOVERED = [
  { id: 'n1', name: 'OPPO Find X7', os: 'Android 14', connection: 'wifi' },
  { id: 'n2', name: 'vivo X100', os: 'Android 14', connection: 'usb' },
  { id: 'n3', name: 'iPhone 13', os: 'iOS 17.5', connection: 'wifi' },
];

export const INITIAL_RECENT = [
  {
    name: 'Samsung Galaxy S24',
    os: 'Android 14',
    connection: 'wifi',
    time: '今天 12:40',
    apps: appsByIds(['xiaohongshu', 'douyin']),
  },
  {
    name: 'iPhone 13',
    os: 'iOS 17.5',
    connection: 'usb',
    time: '昨天 21:15',
    apps: appsByIds(['wechat']),
  },
  {
    name: 'OPPO Find X7',
    os: 'Android 14',
    connection: 'wifi',
    time: '昨天 18:02',
    apps: appsByIds(['douyin', 'bilibili', 'taobao']),
  },
];
