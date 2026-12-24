(function (global) {
  'use strict';

  const languages = [
    { code: 'zh-CN', label: '简体中文', htmlLang: 'zh-Hans' },
    { code: 'zh-TW', label: '繁體中文', htmlLang: 'zh-Hant' },
    { code: 'en', label: 'English', htmlLang: 'en' },
    { code: 'ja', label: '日本語', htmlLang: 'ja' }
  ];

  const htmlLangMap = Object.fromEntries(languages.map(item => [item.code, item.htmlLang]));

  const messages = {
    'zh-CN': {
      'nav.skins': '我的皮肤',
      'nav.store': '指针商店',
      'nav.mix': '混搭皮肤',
      'nav.apps': '应用联动',
      'nav.settings': '设置',
      'nav.backHome': '返回皮肤库',
      'nav.backStore': '返回商店',

      'system.menu': '系统操作',
      'system.undo': '撤销上次应用',
      'system.reset': '恢复 Windows 默认',
      'system.recover': '恢复中断操作',
      'system.trash': '皮肤回收站',
      'system.loading': '正在加载皮肤库',

      'home.title': '我的皮肤',
      'home.subtitle': '打开皮肤预览，或直接应用到 Windows。',
      'home.import': '导入皮肤',
      'home.example': '添加示例',
      'home.searchPlaceholder': '搜索名称或标签',
      'home.favoriteFilter': '★ 只看收藏',
      'home.clearFilter': '清空筛选',
      'home.emptyTitle': '添加第一套皮肤',
      'home.emptySubtitle': '拖入 ZIP、文件夹或一组 CUR／ANI 文件。',
      'home.emptyExample': '试用内置示例',
      'home.historyTitle': '最近使用',
      'home.historyClear': '清空记录',
      'home.historyEmpty': '暂无最近使用记录',
      'home.cardSize': '卡片大小',
      'home.cardCompact': '紧凑',
      'home.cardMedium': '标准',
      'home.cardLarge': '大图',
      'home.dragReorderHint': '拖拽卡片可自定义排序',
      'home.customCover': '自定义封面指针',

      'store.title': '指针商店',
      'store.subtitle': '发现来自 GitHub 的免费 Windows 指针皮肤。',
      'store.refresh': '刷新目录',
      'store.checkUpdates': '检查更新',
      'store.downloads': '下载管理',
      'store.submit': '投稿皮肤',
      'store.searchPlaceholder': '搜索名称、作者、分类、风格',
      'store.searchGithub': '在 GitHub 搜索更多',
      'store.wishlist': '♡ 愿望清单',
      'store.allStates': '全部状态',
      'store.installed': '已下载',
      'store.hasUpdates': '有更新',
      'store.notInstalled': '未下载',

      'mix.title': '混搭工坊',
      'mix.subtitle': '从不同皮肤中自由挑选每个状态的指针，组合成专属方案。',
      'mix.save': '保存混搭皮肤',
      'mix.reset': '重置选择',
      'mix.preview': '预览组合',
      'mix.namePlaceholder': '输入混搭皮肤名称',

      'apps.title': '应用联动',
      'apps.subtitle': '切换前台应用时自动匹配指定指针皮肤。',
      'apps.addRule': '添加联动规则',
      'apps.enable': '启用应用联动',
      'apps.empty': '尚未配置应用联动规则',

      'settings.title': '设置',
      'settings.subtitle': '自定义外观、语言与桌面行为。',
      'settings.appearance': '外观与个性化',
      'settings.themeMode': '颜色模式',
      'settings.themeSystem': '跟随系统',
      'settings.themeLight': '浅色模式',
      'settings.themeDark': '深色模式',
      'settings.language': '界面语言',
      'settings.background': '背景主题',
      'settings.bgDefault': '默认晴空',
      'settings.bgMint': '薄荷微风',
      'settings.bgTwilight': '暮色微光',
      'settings.bgMidnight': '午夜深蓝',
      'settings.bgSunset': '落日余晖',
      'settings.bgCustom': '自定义渐变',
      'settings.bgStart': '起始颜色',
      'settings.bgEnd': '结束颜色',
      'settings.cardSize': '皮肤卡片尺寸',
      'settings.general': '常规设置',
      'settings.launchAtLogin': '开机自动启动',
      'settings.autoUpdate': '自动检查更新',
      'settings.randomRotation': '定时随机切换',
      'settings.shortcuts': '全局快捷键',
      'settings.changelog': '更新日志',
      'settings.close': '关闭',

      'changelog.title': '更新日志',
      'changelog.subtitle': '查看 Cursor Studio 各版本的主要功能与改进。',
      'changelog.close': '关闭'
    },

    'zh-TW': {
      'nav.skins': '我的皮膚',
      'nav.store': '游標商店',
      'nav.mix': '混搭皮膚',
      'nav.apps': '應用聯動',
      'nav.settings': '設定',
      'nav.backHome': '返回皮膚庫',
      'nav.backStore': '返回商店',

      'system.menu': '系統操作',
      'system.undo': '復原上次套用',
      'system.reset': '恢復 Windows 預設',
      'system.recover': '恢復中斷操作',
      'system.trash': '皮膚資源回收筒',
      'system.loading': '正在載入皮膚庫',

      'home.title': '我的皮膚',
      'home.subtitle': '開啟皮膚預覽，或直接套用到 Windows。',
      'home.import': '匯入皮膚',
      'home.example': '新增範例',
      'home.searchPlaceholder': '搜尋名稱或標籤',
      'home.favoriteFilter': '★ 只看收藏',
      'home.clearFilter': '清除篩選',
      'home.emptyTitle': '新增第一套皮膚',
      'home.emptySubtitle': '拖入 ZIP、資料夾或一組 CUR／ANI 檔案。',
      'home.emptyExample': '試用內建範例',
      'home.historyTitle': '最近使用',
      'home.historyClear': '清除紀錄',
      'home.historyEmpty': '暫無最近使用紀錄',
      'home.cardSize': '卡片大小',
      'home.cardCompact': '精簡',
      'home.cardMedium': '標準',
      'home.cardLarge': '大圖',
      'home.dragReorderHint': '拖曳卡片可自訂排序',
      'home.customCover': '自訂封面游標',

      'store.title': '游標商店',
      'store.subtitle': '探索來自 GitHub 的免費 Windows 游標皮膚。',
      'store.refresh': '重新整理目錄',
      'store.checkUpdates': '檢查更新',
      'store.downloads': '下載管理',
      'store.submit': '投稿皮膚',
      'store.searchPlaceholder': '搜尋名稱、作者、分類、風格',
      'store.searchGithub': '在 GitHub 搜尋更多',
      'store.wishlist': '♡ 願望清單',
      'store.allStates': '全部狀態',
      'store.installed': '已下載',
      'store.hasUpdates': '有更新',
      'store.notInstalled': '未下載',

      'mix.title': '混搭工坊',
      'mix.subtitle': '從不同皮膚中自由挑選每個狀態的游標，組合成專屬方案。',
      'mix.save': '儲存混搭皮膚',
      'mix.reset': '重設選擇',
      'mix.preview': '預覽組合',
      'mix.namePlaceholder': '輸入混搭皮膚名稱',

      'apps.title': '應用聯動',
      'apps.subtitle': '切換前景應用程式時自動套用指定游標皮膚。',
      'apps.addRule': '新增聯動規則',
      'apps.enable': '啟用應用聯動',
      'apps.empty': '尚未設定應用聯動規則',

      'settings.title': '設定',
      'settings.subtitle': '自訂外觀、語言與桌面行為。',
      'settings.appearance': '外觀與個人化',
      'settings.themeMode': '色彩模式',
      'settings.themeSystem': '跟隨系統',
      'settings.themeLight': '淺色模式',
      'settings.themeDark': '深色模式',
      'settings.language': '介面語言',
      'settings.background': '背景主題',
      'settings.bgDefault': '預設晴空',
      'settings.bgMint': '薄荷微風',
      'settings.bgTwilight': '暮色微光',
      'settings.bgMidnight': '午夜深藍',
      'settings.bgSunset': '落日餘暉',
      'settings.bgCustom': '自訂漸層',
      'settings.bgStart': '起始顏色',
      'settings.bgEnd': '結束顏色',
      'settings.cardSize': '皮膚卡片尺寸',
      'settings.general': '一般設定',
      'settings.launchAtLogin': '開機自動啟動',
      'settings.autoUpdate': '自動檢查更新',
      'settings.randomRotation': '定時隨機切換',
      'settings.shortcuts': '全域快捷鍵',
      'settings.changelog': '更新日誌',
      'settings.close': '關閉',

      'changelog.title': '更新日誌',
      'changelog.subtitle': '檢視 Cursor Studio 各版本的主要功能與改進。',
      'changelog.close': '關閉'
    },

    en: {
      'nav.skins': 'My Skins',
      'nav.store': 'Cursor Store',
      'nav.mix': 'Mix Studio',
      'nav.apps': 'App Rules',
      'nav.settings': 'Settings',
      'nav.backHome': 'Back to Library',
      'nav.backStore': 'Back to Store',

      'system.menu': 'System Actions',
      'system.undo': 'Undo Last Apply',
      'system.reset': 'Restore Windows Default',
      'system.recover': 'Recover Interrupted Apply',
      'system.trash': 'Skin Recycle Bin',
      'system.loading': 'Loading skin library',

      'home.title': 'My Skins',
      'home.subtitle': 'Preview cursor themes or apply them directly to Windows.',
      'home.import': 'Import Skin',
      'home.example': 'Add Example',
      'home.searchPlaceholder': 'Search by name or tag',
      'home.favoriteFilter': '★ Favorites Only',
      'home.clearFilter': 'Clear Filters',
      'home.emptyTitle': 'Add Your First Skin',
      'home.emptySubtitle': 'Drop a ZIP, folder, or set of CUR/ANI files here.',
      'home.emptyExample': 'Try Built-in Example',
      'home.historyTitle': 'Recently Used',
      'home.historyClear': 'Clear History',
      'home.historyEmpty': 'No recently used skins yet',
      'home.cardSize': 'Card Size',
      'home.cardCompact': 'Compact',
      'home.cardMedium': 'Medium',
      'home.cardLarge': 'Large',
      'home.dragReorderHint': 'Drag cards to reorder',
      'home.customCover': 'Custom Cover Cursor',

      'store.title': 'Cursor Store',
      'store.subtitle': 'Discover free Windows cursor themes curated from GitHub.',
      'store.refresh': 'Refresh Catalog',
      'store.checkUpdates': 'Check Updates',
      'store.downloads': 'Downloads',
      'store.submit': 'Submit Skin',
      'store.searchPlaceholder': 'Search name, author, category, style',
      'store.searchGithub': 'Search More on GitHub',
      'store.wishlist': '♡ Wishlist',
      'store.allStates': 'All States',
      'store.installed': 'Installed',
      'store.hasUpdates': 'Update Available',
      'store.notInstalled': 'Not Installed',

      'mix.title': 'Mix Studio',
      'mix.subtitle': 'Pick individual cursor roles from different skins to build your own set.',
      'mix.save': 'Save Mixed Skin',
      'mix.reset': 'Reset Selection',
      'mix.preview': 'Preview Mix',
      'mix.namePlaceholder': 'Enter mixed skin name',

      'apps.title': 'App Rules',
      'apps.subtitle': 'Automatically switch cursor themes based on the active foreground app.',
      'apps.addRule': 'Add App Rule',
      'apps.enable': 'Enable App Rules',
      'apps.empty': 'No app rules configured yet',

      'settings.title': 'Settings',
      'settings.subtitle': 'Customize appearance, language, and desktop behavior.',
      'settings.appearance': 'Appearance & Personalization',
      'settings.themeMode': 'Color Mode',
      'settings.themeSystem': 'Follow System',
      'settings.themeLight': 'Light',
      'settings.themeDark': 'Dark',
      'settings.language': 'Interface Language',
      'settings.background': 'Background Theme',
      'settings.bgDefault': 'Default Sky',
      'settings.bgMint': 'Mint Breeze',
      'settings.bgTwilight': 'Twilight Glow',
      'settings.bgMidnight': 'Midnight Blue',
      'settings.bgSunset': 'Sunset Warmth',
      'settings.bgCustom': 'Custom Gradient',
      'settings.bgStart': 'Start Color',
      'settings.bgEnd': 'End Color',
      'settings.cardSize': 'Skin Card Size',
      'settings.general': 'General',
      'settings.launchAtLogin': 'Launch at Login',
      'settings.autoUpdate': 'Check Updates Automatically',
      'settings.randomRotation': 'Scheduled Random Rotation',
      'settings.shortcuts': 'Global Shortcuts',
      'settings.changelog': 'Changelog',
      'settings.close': 'Close',

      'changelog.title': 'Changelog',
      'changelog.subtitle': 'See what is new and improved across Cursor Studio releases.',
      'changelog.close': 'Close'
    },

    ja: {
      'nav.skins': 'マイスキン',
      'nav.store': 'カーソルストア',
      'nav.mix': 'ミックス工房',
      'nav.apps': 'アプリ連携',
      'nav.settings': '設定',
      'nav.backHome': 'ライブラリに戻る',
      'nav.backStore': 'ストアに戻る',

      'system.menu': 'システム操作',
      'system.undo': '直前の適用を元に戻す',
      'system.reset': 'Windows 標準に戻す',
      'system.recover': '中断した操作を復旧',
      'system.trash': 'スキンごみ箱',
      'system.loading': 'スキンライブラリを読み込み中',

      'home.title': 'マイスキン',
      'home.subtitle': 'スキンをプレビューして、そのまま Windows に適用できます。',
      'home.import': 'スキンをインポート',
      'home.example': 'サンプルを追加',
      'home.searchPlaceholder': '名前やタグで検索',
      'home.favoriteFilter': '★ お気に入りのみ',
      'home.clearFilter': 'フィルターをクリア',
      'home.emptyTitle': '最初のスキンを追加',
      'home.emptySubtitle': 'ZIP、フォルダー、または CUR／ANI ファイルをドロップしてください。',
      'home.emptyExample': '内蔵サンプルを試す',
      'home.historyTitle': '最近使ったスキン',
      'home.historyClear': '履歴をクリア',
      'home.historyEmpty': '最近使った履歴はまだありません',
      'home.cardSize': 'カードサイズ',
      'home.cardCompact': 'コンパクト',
      'home.cardMedium': '標準',
      'home.cardLarge': '大きい',
      'home.dragReorderHint': 'カードをドラッグして並び替え',
      'home.customCover': 'カバーカーソルを変更',

      'store.title': 'カーソルストア',
      'store.subtitle': 'GitHub から厳選された無料の Windows カーソルスキンを探せます。',
      'store.refresh': 'カタログを更新',
      'store.checkUpdates': 'アップデート確認',
      'store.downloads': 'ダウンロード管理',
      'store.submit': 'スキンを投稿',
      'store.searchPlaceholder': '名前・作者・カテゴリ・スタイルで検索',
      'store.searchGithub': 'GitHub でもっと探す',
      'store.wishlist': '♡ ウィッシュリスト',
      'store.allStates': 'すべての状態',
      'store.installed': 'ダウンロード済み',
      'store.hasUpdates': '更新あり',
      'store.notInstalled': '未ダウンロード',

      'mix.title': 'ミックス工房',
      'mix.subtitle': '複数のスキンから各状態のカーソルを自由に組み合わせてオリジナルを作成します。',
      'mix.save': 'ミックススキンを保存',
      'mix.reset': '選択をリセット',
      'mix.preview': '組み合わせをプレビュー',
      'mix.namePlaceholder': 'ミックススキン名を入力',

      'apps.title': 'アプリ連携',
      'apps.subtitle': 'アクティブなアプリに応じてカーソルスキンを自動で切り替えます。',
      'apps.addRule': '連携ルールを追加',
      'apps.enable': 'アプリ連携を有効にする',
      'apps.empty': 'アプリ連携ルールはまだ設定されていません',

      'settings.title': '設定',
      'settings.subtitle': '外観・言語・デスクトップ動作をカスタマイズします。',
      'settings.appearance': '外観とパーソナライズ',
      'settings.themeMode': 'カラーモード',
      'settings.themeSystem': 'システムに合わせる',
      'settings.themeLight': 'ライトモード',
      'settings.themeDark': 'ダークモード',
      'settings.language': '表示言語',
      'settings.background': '背景テーマ',
      'settings.bgDefault': 'デフォルトスカイ',
      'settings.bgMint': 'ミントブリーズ',
      'settings.bgTwilight': 'トワイライト',
      'settings.bgMidnight': 'ミッドナイトブルー',
      'settings.bgSunset': 'サンセット',
      'settings.bgCustom': 'カスタムグラデーション',
      'settings.bgStart': '開始色',
      'settings.bgEnd': '終了色',
      'settings.cardSize': 'スキンカードサイズ',
      'settings.general': '一般設定',
      'settings.launchAtLogin': 'ログイン時に自動起動',
      'settings.autoUpdate': '自動で更新を確認',
      'settings.randomRotation': '定期ランダム切替',
      'settings.shortcuts': 'グローバルショートカット',
      'settings.changelog': '更新履歴',
      'settings.close': '閉じる',

      'changelog.title': '更新履歴',
      'changelog.subtitle': 'Cursor Studio の各バージョンにおける主な新機能と改善点です。',
      'changelog.close': '閉じる'
    }
  };

  const changelog = [
    {
      version: 'v1.0.0',
      date: '2026-04-12',
      title: '正式版发布 · 个性化外观与多语言体验',
      items: [
        '新增深色模式与跟随系统配色，并支持 5 套预设渐变背景与自定义双色渐变。',
        '支持简体中文、繁體中文、English、日本語四种界面语言实时切换。',
        '新增皮肤卡片紧凑／标准／大图三档尺寸、拖拽自定义排序与自定义封面指针。',
        '新增最近使用记录，自动同步皮肤更新与删除状态，并支持一键清空。',
        '新增内置更新日志面板，随时查看版本演进记录。'
      ]
    },
    {
      version: 'v0.9.0',
      date: '2026-03-28',
      title: '混搭工坊与应用联动',
      items: [
        '推出混搭工坊，可从不同皮肤自由挑选 15 个系统角色指针生成新方案。',
        '新增应用联动规则，切换前台窗口时自动应用对应指针皮肤。',
        '新增 15 秒安全试用模式，确认前可一键恢复原指针。'
      ]
    },
    {
      version: 'v0.8.0',
      date: '2026-03-10',
      title: '指针商店与下载管理',
      items: [
        '上线内置指针商店，支持按分类、状态与愿望清单浏览 GitHub 免费皮肤。',
        '新增下载管理面板、版本更新检测与 SHA-256 完整性校验。',
        '优化皮肤库搜索、收藏筛选与回收站恢复流程。'
      ]
    },
    {
      version: 'v0.7.0',
      date: '2026-02-20',
      title: '定时轮换与桌面托盘增强',
      items: [
        '新增定时随机切换指针功能，支持自定义间隔与精选池模式。',
        '支持全局快捷键与系统托盘快速操作，降低日常切换成本。',
        '完善原子化写入与中断恢复机制，确保系统指针配置安全可靠。'
      ]
    }
  ];

  let currentLang = 'zh-CN';

  function resolveLang(lang) {
    if (typeof lang === 'string' && Object.prototype.hasOwnProperty.call(messages, lang)) return lang;
    return 'zh-CN';
  }

  function t(key, lang) {
    const target = resolveLang(lang || currentLang);
    const dict = messages[target];
    if (dict && Object.prototype.hasOwnProperty.call(dict, key)) return dict[key];
    const fallback = messages['zh-CN'];
    if (fallback && Object.prototype.hasOwnProperty.call(fallback, key)) return fallback[key];
    return String(key);
  }

  function applyI18n(lang) {
    const resolved = resolveLang(lang);
    currentLang = resolved;
    if (typeof document === 'undefined' || !document.documentElement) return resolved;

    document.documentElement.lang = htmlLangMap[resolved] || resolved;

    const textNodes = document.querySelectorAll('[data-i18n]');
    for (const el of textNodes) {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key, resolved);
    }

    const placeholderNodes = document.querySelectorAll('[data-i18n-placeholder]');
    for (const el of placeholderNodes) {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) el.setAttribute('placeholder', t(key, resolved));
    }

    const ariaNodes = document.querySelectorAll('[data-i18n-aria]');
    for (const el of ariaNodes) {
      const key = el.getAttribute('data-i18n-aria');
      if (key) el.setAttribute('aria-label', t(key, resolved));
    }

    return resolved;
  }

  global.cursorI18n = {
    languages,
    messages,
    changelog,
    getCurrentLang: () => currentLang,
    t,
    applyI18n
  };
})(typeof window !== 'undefined' ? window : globalThis);
