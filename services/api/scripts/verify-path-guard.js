/**
 * 路径守卫接入验证（模拟 fnOS 容器内的环境变量）。
 *
 * 用法：node services/api/scripts/verify-path-guard.js
 */
process.env.MUSIC_BASE_DIR = '/music';
process.env.AUDIO_BOOK_DIR = '/audio';
process.env.MV_BASE_DIR = '/mv';
process.env.CACHE_DIR = '/covers';
process.env.TXT_BASE_DIR = '/txt';

const path = require('path');
const fs = require('fs');
const os = require('os');

const apiRoot = path.resolve(__dirname, '..');
const { assertAuthorizedPathList, getMediaRoots, allMediaRoots, getAppRuntimeRoots } = require(
  path.join(apiRoot, 'dist', 'common', 'media-roots'),
);
const { assertWithinRoots, isStorageVolumePath, UnsafePathError } = require(
  path.join(apiRoot, 'dist', 'common', 'path-guard'),
);

let passed = 0;
let failed = 0;

const check = (name, fn) => {
  try {
    fn();
    passed++;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failed++;
    console.log(`  ✗ ${name} -> ${error.message}`);
  }
};

const rejects = (fn, expectMessage) => {
  try {
    fn();
  } catch (error) {
    if (error instanceof UnsafePathError || (expectMessage && error.message.includes(expectMessage))) {
      return;
    }
    throw new Error(`抛出了非预期错误：${error.message}`);
  }
  throw new Error('本应被拒绝，却通过了');
};

const accepts = (fn) => {
  const value = fn();
  if (!value) throw new Error('本应被接受');
  return value;
};

console.log('== 授权根目录 ==');
const roots = getMediaRoots();
console.log(JSON.stringify(roots, null, 2));

console.log('\n== 导入任务路径校验 ==');
check('音乐目录：授权目录本身被接受', () =>
  accepts(() => assertAuthorizedPathList(undefined, roots.music, '音乐目录')),
);
check('音乐目录：子目录被接受', () =>
  accepts(() => assertAuthorizedPathList('/music/Artist/Album', roots.music, '音乐目录')),
);
check('音乐目录：/ 被拒绝', () => rejects(() => assertAuthorizedPathList('/', roots.music, '音乐目录')));
check('音乐目录：/etc 被拒绝', () =>
  rejects(() => assertAuthorizedPathList('/etc', roots.music, '音乐目录')),
);
check('音乐目录：/tmp 被拒绝', () =>
  rejects(() => assertAuthorizedPathList('/tmp', roots.music, '音乐目录')),
);
check('音乐目录：/vol1 伪装的宿主路径被拒绝', () =>
  rejects(() => assertAuthorizedPathList('/vol1/1000/Music', roots.music, '音乐目录')),
);
check('音乐目录：目录穿越被拒绝', () =>
  rejects(() => assertAuthorizedPathList('/music/../../etc/passwd', roots.music, '音乐目录')),
);
check('音乐目录：编码穿越被拒绝', () =>
  rejects(() => assertAuthorizedPathList('/music/%2e%2e%2fetc', roots.music, '音乐目录')),
);
check('音乐目录：双重编码穿越被拒绝', () =>
  rejects(() => assertAuthorizedPathList('/music/%252e%252e%252fetc', roots.music, '音乐目录')),
);
check('音乐目录：前缀伪装被拒绝', () =>
  rejects(() => assertAuthorizedPathList('/musics', roots.music, '音乐目录')),
);
check('有声书目录：/audio/Book 被接受', () =>
  accepts(() => assertAuthorizedPathList('/audio/Book', roots.audiobook, '有声书目录')),
);
check('MV 目录：/mv/Clip 被接受', () =>
  accepts(() => assertAuthorizedPathList('/mv/Clip', roots.mv, 'MV 目录')),
);
check('缓存目录：/covers 被接受', () =>
  accepts(() => assertAuthorizedPathList('/covers', roots.cache, '缓存目录')),
);
check('缓存目录：/data 被拒绝', () =>
  rejects(() => assertAuthorizedPathList('/data', roots.cache, '缓存目录')),
);
check('多路径列表（分号分隔）被接受', () =>
  accepts(() => assertAuthorizedPathList('/music/A;/music/B', roots.music, '音乐目录')),
);
check('多路径列表中混入越界路径时整体被拒绝', () =>
  rejects(() => assertAuthorizedPathList('/music/A;/etc', roots.music, '音乐目录')),
);

console.log('\n== 软链逃逸 ==');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'audiodock-verify-'));
const mediaDir = path.join(tmpRoot, 'media');
fs.mkdirSync(mediaDir, { recursive: true });
fs.symlinkSync('/etc', path.join(mediaDir, 'etc-link'), 'dir');
check('软链指向授权目录外时被拒绝', () =>
  rejects(() => assertAuthorizedPathList(path.join(mediaDir, 'etc-link'), [mediaDir], '音乐目录')),
);
fs.rmSync(tmpRoot, { recursive: true, force: true });

console.log('\n== fnOS 存储卷判定 ==');
check('/vol1/1000/Music 是存储卷路径', () => {
  if (!isStorageVolumePath('/vol1/1000/Music')) throw new Error('应为存储卷');
});
check('/volume-fake/music 不是存储卷路径', () => {
  if (isStorageVolumePath('/volume-fake/music')) throw new Error('不应为存储卷');
});
check('/etc 不是存储卷路径', () => {
  if (isStorageVolumePath('/etc')) throw new Error('不应为存储卷');
});

console.log('\n== 播放路径校验 ==');
const allowed = [...allMediaRoots(roots), ...getAppRuntimeRoots()];
check('授权目录内的文件可播放', () => accepts(() => assertWithinRoots('/music/a.mp3', allowed)));
check('授权目录外的文件被拒绝', () =>
  rejects(() => assertWithinRoots('/etc/passwd', allowed)),
);

console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
process.exit(failed === 0 ? 0 : 1);
