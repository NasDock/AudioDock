import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  assertStorageVolumePath,
  assertWithinRoots,
  decodePathFully,
  isPathInside,
  isStorageVolumePath,
  normalizeRelativePath,
  realPathBestEffort,
  resolveWithinRoot,
  safeFileName,
  UnsafePathError,
} from './path-guard';
import { assertAuthorizedPathList } from './media-roots';

describe('path-guard', () => {
  let tmpRoot: string;
  let tmpMusic: string;

  beforeAll(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'audiodock-path-guard-'));
    tmpMusic = path.join(tmpRoot, 'music');
    fs.mkdirSync(path.join(tmpMusic, 'Artist'), { recursive: true });
    fs.writeFileSync(path.join(tmpMusic, 'Artist', 'song.mp3'), 'x');
  });

  afterAll(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  describe('decodePathFully', () => {
    it('decodes single encoding', () => {
      expect(decodePathFully('%2e%2e%2f')).toBe('../');
    });

    it('decodes double encoding', () => {
      expect(decodePathFully('%252e%252e%252f')).toBe('../');
    });

    it('keeps malformed sequences', () => {
      expect(decodePathFully('%zz')).toBe('%zz');
    });
  });

  describe('normalizeRelativePath', () => {
    it('rejects parent traversal', () => {
      expect(() => normalizeRelativePath('../etc/passwd')).toThrow(UnsafePathError);
    });

    it('rejects encoded traversal', () => {
      expect(() => normalizeRelativePath('%2e%2e%2fetc/passwd')).toThrow(UnsafePathError);
    });

    it('rejects double encoded traversal', () => {
      expect(() => normalizeRelativePath('%252e%252e%252fetc/passwd')).toThrow(UnsafePathError);
    });

    it('rejects windows style traversal', () => {
      expect(() => normalizeRelativePath('..\\etc\\passwd')).toThrow(UnsafePathError);
    });

    it('rejects NUL bytes', () => {
      expect(() => normalizeRelativePath('a\0b')).toThrow(UnsafePathError);
    });

    it('normalizes dots and separators', () => {
      expect(normalizeRelativePath('./Artist//song.mp3')).toBe('Artist/song.mp3');
    });
  });

  describe('isPathInside', () => {
    it('accepts the same path', () => {
      expect(isPathInside('/vol1/share', '/vol1/share')).toBe(true);
    });

    it('accepts children', () => {
      expect(isPathInside('/vol1/share', '/vol1/share/music')).toBe(true);
    });

    it('rejects prefix lookalikes', () => {
      expect(isPathInside('/vol1/share', '/vol1/share-other')).toBe(false);
    });

    it('rejects parents', () => {
      expect(isPathInside('/vol1/share/music', '/vol1/share')).toBe(false);
    });
  });

  describe('resolveWithinRoot', () => {
    it('resolves inside the root', () => {
      const resolved = resolveWithinRoot(tmpMusic, 'Artist/song.mp3');
      expect(resolved).toBe(path.join(tmpMusic, 'Artist', 'song.mp3'));
    });

    it('rejects traversal', () => {
      expect(() => resolveWithinRoot(tmpMusic, '../secret.txt')).toThrow(UnsafePathError);
    });

    it('rejects symlink escape', () => {
      const link = path.join(tmpMusic, 'escape');
      fs.symlinkSync('/etc', link, 'dir');
      try {
        expect(() => resolveWithinRoot(tmpMusic, 'escape/passwd')).toThrow(UnsafePathError);
      } finally {
        fs.unlinkSync(link);
      }
    });
  });

  describe('assertWithinRoots', () => {
    it('accepts a path inside a root', () => {
      expect(assertWithinRoots(path.join(tmpMusic, 'Artist'), [tmpMusic])).toBe(
        path.join(tmpMusic, 'Artist'),
      );
    });

    it('accepts the root itself', () => {
      expect(assertWithinRoots(tmpMusic, [tmpMusic])).toBe(tmpMusic);
    });

    it('rejects paths outside the roots', () => {
      expect(() => assertWithinRoots('/etc', [tmpMusic])).toThrow(UnsafePathError);
    });

    it('rejects prefix lookalikes', () => {
      expect(() => assertWithinRoots(`${tmpMusic}-other`, [tmpMusic])).toThrow(UnsafePathError);
    });
  });

  describe('realPathBestEffort', () => {
    it('returns an absolute path for non existing targets', () => {
      const target = path.join(tmpMusic, 'not', 'exist.mp3');
      expect(realPathBestEffort(target)).toBe(target);
    });
  });

  describe('safeFileName', () => {
    it('keeps only the file name', () => {
      expect(safeFileName('/etc/passwd')).toBe('passwd');
      expect(safeFileName('..\\..\\evil.mp3')).toBe('evil.mp3');
    });

    it('rejects empty names', () => {
      expect(() => safeFileName('')).toThrow(UnsafePathError);
      expect(() => safeFileName('..')).toThrow(UnsafePathError);
    });
  });

  describe('storage volume', () => {
    it('accepts real volumes', () => {
      expect(isStorageVolumePath('/vol1')).toBe(true);
      expect(isStorageVolumePath('/vol1/1000/Music')).toBe(true);
      expect(isStorageVolumePath('/vol22/1000/Music')).toBe(true);
    });

    it('rejects lookalikes and system paths', () => {
      expect(isStorageVolumePath('/volume-fake/music')).toBe(false);
      expect(isStorageVolumePath('/etc')).toBe(false);
      expect(isStorageVolumePath('/tmp')).toBe(false);
      expect(isStorageVolumePath('/')).toBe(false);
    });

    it('throws for non volume paths', () => {
      expect(() => assertStorageVolumePath('/etc')).toThrow(UnsafePathError);
      expect(assertStorageVolumePath('/vol1/music')).toBe('/vol1/music');
    });
  });

  describe('assertAuthorizedPathList', () => {
    const roots = () => [tmpMusic];

    it('falls back to the roots when nothing is passed', () => {
      expect(assertAuthorizedPathList(undefined, roots(), '音乐目录')).toEqual(roots());
      expect(assertAuthorizedPathList('', roots(), '音乐目录')).toEqual(roots());
    });

    it('accepts paths inside the roots', () => {
      const result = assertAuthorizedPathList(path.join(tmpMusic, 'Artist'), roots(), '音乐目录');
      expect(result).toEqual([path.join(tmpMusic, 'Artist')]);
    });

    it('accepts semicolon separated lists', () => {
      const result = assertAuthorizedPathList(
        `${path.join(tmpMusic, 'Artist')};${path.join(tmpMusic, 'Artist')}`,
        roots(),
        '音乐目录',
      );
      expect(result).toEqual([path.join(tmpMusic, 'Artist')]);
    });

    it('rejects system directories', () => {
      expect(() => assertAuthorizedPathList('/etc', roots(), '音乐目录')).toThrow(UnsafePathError);
      expect(() => assertAuthorizedPathList('/', roots(), '音乐目录')).toThrow(UnsafePathError);
      expect(() => assertAuthorizedPathList('/tmp', roots(), '音乐目录')).toThrow(UnsafePathError);
    });

    it('rejects traversal payloads', () => {
      expect(() =>
        assertAuthorizedPathList(`${tmpMusic}/../../etc/passwd`, roots(), '音乐目录'),
      ).toThrow(UnsafePathError);
    });

    it('rejects encoded traversal payloads', () => {
      expect(() =>
        assertAuthorizedPathList(`${tmpMusic}/%2e%2e%2fetc`, roots(), '音乐目录'),
      ).toThrow(UnsafePathError);
      expect(() =>
        assertAuthorizedPathList(`${tmpMusic}/%252e%252e%252fetc`, roots(), '音乐目录'),
      ).toThrow(UnsafePathError);
    });
  });
});
