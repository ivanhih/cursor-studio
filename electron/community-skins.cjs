'use strict';

const raw = 'https://raw.githubusercontent.com/';
const samRepository = 'SamToki/Sam-Toki-Mouse-Cursors';
const samVersion = 'v10.01';
const samSource = raw + samRepository + '/' + samVersion + '/PROJECT/STMC/';

function samToki({ id, name, zip, variant, working, summary, keywords, categories, shared = {} }) {
  const files = [
    '01 Pointer.cur', '02 Help.cur', working, '04 Spinner.ani', '05 Cross.cur',
    '06 Beam.cur', '07 Pen.cur', '08 Not Allowed.cur', '09 NS.cur', '10 EW.cur',
    '11 NWSE.cur', '12 NESW.cur', '13 Hand.cur', '14 Mirrored Pointer.cur', '15 Finger.cur'
  ].map((file, index) => 'STMC ' + (shared[index + 1] || variant) + ' ' + file);
  const rolePreviews = files.map(file => samSource + encodeURIComponent(file));
  return {
    id, name, author: 'Sam Toki', version: samVersion, summary, keywords, categories, files,
    repository: samRepository, folder: 'STMC',
    license: 'CC BY-NC-SA 3.0 · 仅个人使用',
    filenameTemplate: zip,
    preview: [rolePreviews[0], rolePreviews[6], rolePreviews[8]],
    rolePreviews
  };
}

const prtsFiles = 'Arrow.cur Help.cur AppStarting.ani Wait.ani Cross.cur IBeam.cur Handwriting.cur NO.cur SizeNS.cur SizeWE.cur SizeNWSE.cur SizeNESW.cur SizeAll.cur UpArrow.cur Hand.cur'.split(' ');
const baFiles = [
  'base.cur', 'help_rio.cur', 'background_aris.ani', 'loading_v1.ani', 'areaselect.cur',
  'text.ani', 'pen.cur', 'block.cur', 'NS.cur', 'EW.cur', 'diag1.cur', 'diag2.cur',
  'move.cur', 'alternative.cur', 'link.cur'
].map(file => 'millennium_' + file);

module.exports = [
  samToki({
    id: 'genshin-elements', name: '原神 · 元素概念', zip: 'STMC.3.Genshin.zip', variant: 'Genshin',
    working: '03 Blinking Pointer.ani', summary: '原神概念系列的基本配色，搭配闪烁指针与转动动画。',
    categories: ['游戏', '二次元', '动态'],
    keywords: '原神 米哈游 二次元 同人 动画 Genshin Impact Sam Toki',
    shared: { 5: 'Common', 6: 'Common', 8: 'Common', 13: 'Common', 15: 'Common' }
  }),
  samToki({
    id: 'genshin-nahida', name: '原神 · 纳西妲', zip: 'STMC.4.Genshin.Nahida.zip', variant: 'Genshin Nahida',
    working: '03 Blinking Pointer.ani', summary: '纳西妲主题的草元素配色与动态指针。',
    categories: ['游戏', '二次元', '角色', '绿色', '动态'],
    keywords: '原神 纳西妲 米哈游 草神 绿色 二次元 动画 Genshin Impact Nahida Sam Toki',
    shared: { 2: 'Genshin', 8: 'Common', 13: 'Common', 15: 'Common' }
  }),
  samToki({
    id: 'genshin-furina', name: '原神 · 芙宁娜', zip: 'STMC.6.Genshin.Furina.zip', variant: 'Genshin Furina',
    working: '03 Pointer with Spinner.ani', summary: '芙宁娜主题的蓝色概念指针，带转动动画。',
    categories: ['游戏', '二次元', '角色', '蓝色', '动态'],
    keywords: '原神 芙宁娜 米哈游 水神 蓝色 二次元 动画 Genshin Impact Furina Sam Toki',
    shared: { 2: 'Genshin', 5: 'Common', 8: 'Common', 13: 'Common', 15: 'Common' }
  }),
  {
    id: 'arknights-prts', name: '明日方舟 · PRTS', author: '武乙凌薇', version: '仓库版',
    repository: 'lsy-404/PRTS_cursor', license: 'MIT',
    summary: '武乙凌薇制作的 PRTS 主题，32 像素版，包含忙碌和后台动画。',
    categories: ['游戏', '二次元', '像素', '动态'],
    preview: ['Arrow.cur', 'Help.cur', 'Hand.cur'].map(file => raw + 'lsy-404/PRTS_cursor/main/cursor/' + file),
    rolePreviews: prtsFiles.map(file => raw + 'lsy-404/PRTS_cursor/main/cursor/' + encodeURIComponent(file)),
    archivePath: 'main/PRTS_Cursor@武乙凌薇.zip', folder: 'cursor',
    files: prtsFiles,
    keywords: '明日方舟 鹰角 罗德岛 PRTS 二次元 同人 动画 Arknights 武乙凌薇'
  },
  {
    id: 'blue-archive-millennium', name: '蔚蓝档案 · 千禧年', author: 'makipom', version: 'millennium-1.3',
    repository: 'makipom/BlueArchive-Cursors', license: 'MIT',
    summary: '千禧年科技学院主题，含爱丽丝后台动画。',
    categories: ['游戏', '二次元', '蓝色', '动态'],
    preview: ['base', 'help_rio', 'link'].map(role =>
      raw + 'makipom/BlueArchive-Cursors/millennium-1.3/Millennium%20Edition/millennium_' + role + '.cur'),
    rolePreviews: baFiles.map(file =>
      raw + 'makipom/BlueArchive-Cursors/millennium-1.3/Millennium%20Edition/' + encodeURIComponent(file)),
    filenameTemplate: 'Blue.Archive.Millennium.Edition.v{tag:strip:millennium-}.zip',
    folder: '',
    files: baFiles,
    keywords: '蔚蓝档案 碧蓝档案 千禧年 爱丽丝 二次元 同人 动画 Blue Archive Millennium'
  },
  samToki({
    id: 'bocchi-ahoge', name: '孤独摇滚 · 呆毛', zip: 'STMC.5.BTR.Ahoge.zip', variant: 'BTR Ahoge',
    working: '03 Pointer with Spinner.ani', summary: '以《孤独摇滚！》的呆毛为灵感，采用作者的默认配色。',
    categories: ['动漫', '二次元', '粉色', '动态'],
    keywords: '孤独摇滚 呆毛 波奇 ぼっち・ざ・ろっく 二次元 动画 Bocchi the Rock BTR Sam Toki',
    shared: { 5: 'Common', 6: 'Common', 13: 'Common', 15: 'Common' }
  }),
  samToki({
    id: 'silent-witch', name: '沉默魔女 · 概念指针', zip: 'STMC.7.Silent.Witch.zip', variant: 'Silent Witch',
    working: '03 Pointer with Spinner.ani', summary: '沉默魔女主题的暖金色概念指针，含动态忙碌样式。',
    categories: ['动漫', '二次元', '动态'],
    keywords: '沉默魔女 默默的魔女 二次元 动画 Silent Witch Sam Toki',
    shared: { 5: 'Common', 6: 'Common', 8: 'Common', 13: 'Common', 15: 'Common' }
  }),
  {
    id: 'kurenawi', name: 'kurenawi 像素指针', author: 'kurenawi', version: 'v1.0.0',
    repository: 'kurenawi/kurenawi-cursors', license: 'CC BY-NC 4.0',
    summary: '红色像素热点搭配原创 Q 版角色，支持动画与多种尺寸。',
    categories: ['像素', '二次元', '角色', '红色', '动态'],
    preview: [raw + 'kurenawi/kurenawi-cursors/main/docs/preview.png'],
    rolePreviews: Array(15).fill(null),
    filenameTemplate: 'kurenawi-cursors-{tag}.zip', folder: 'windows',
    files: 'normal.cur help.cur working.ani busy.ani precision.cur text.cur handwriting.cur unavailable.cur vertical.cur horizontal.cur diagonal1.cur diagonal2.cur move.cur alternate.cur link.cur'.split(' '),
    keywords: '红色 原创 日系 像素 Q版 二次元 动画 pixel anime'
  }
];
