import os
import re
import chardet
from typing import List, Dict


class NovelSplitter:
    """
    智能小说分章节工具。

    章节标记必须出现在行首（允许少量装饰符/空白），避免把正文里的
    “……第十五章，”“……第五卷，莫斯科……”误判成章节标题。
    """

    _NUM = r"[一二三四五六七八九十百千万零〇两0-9]+"

    # 标记后必须跟行尾或常见分隔/括号，进一步排除“第一部分已经建成”这类正文
    _MARKER_RE = re.compile(
        rf"^(?:"
        rf"第{_NUM}[章节回卷部篇]"
        rf"|序[章回]"
        rf"|楔子"
        rf"|引子"
        rf"|内容简介"
        rf"|作者的话"
        rf"|零[、.．]\s*引子"
        rf"|(?:Chapter|Part)\s*\d+"
        rf")(?=$|[\s:：、，,~～\-—（(【「『《》])",
        re.IGNORECASE,
    )

    # 行首允许出现的装饰符（目录符号 / markdown 标记 / 书名号等）
    _LEADING_DECOR = " \t\r\n\u3000\ufeff#*＞>·•◆■『「“‘《【"
    # 标题尾部常见的多余符号：书名号、括号、引号、句读、破折号等
    _TRAILING_JUNK = " \t\r\n》」』】）)]>.!?！？；;，,、：:。~～-—_=\"'“”‘’"
    # 这些符号出现在标题里基本可判定是正文串进来了
    _SENTENCE_END = re.compile(r"[。！？!?]")
    # 成对括号：尾部闭合符号只有在配对存在时才保留
    _BRACKET_PAIRS = {"）": "（", "】": "【", "》": "《", "」": "「", "』": "『", ")": "(", "]": "[", "}": "{"}
    # 标题上限：超过则只保留章节标记，避免整段正文变成标题
    MAX_TITLE_LEN = 40

    @staticmethod
    def detect_encoding(file_path: str) -> str:
        """探测文本编码，优先用严格解码验证常见中文编码。"""
        with open(file_path, "rb") as f:
            raw = f.read(10000)
        for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk", "big5"):
            try:
                raw.decode(enc)
                return "utf-8" if enc == "utf-8-sig" else enc
            except UnicodeDecodeError:
                continue
        result = chardet.detect(raw)
        return result.get("encoding") or "utf-8"

    @classmethod
    def _read_text(cls, file_path: str) -> str:
        with open(file_path, "rb") as f:
            raw = f.read()
        # gb18030 覆盖 gbk；放在 utf-8 之后、chardet 之前，避免 GBK 被误判成单字节编码
        for enc in ("utf-8-sig", "utf-8", "gb18030", "gbk", "big5"):
            try:
                return raw.decode(enc)
            except UnicodeDecodeError:
                continue
        hint = chardet.detect(raw[:10000]).get("encoding")
        if hint:
            try:
                return raw.decode(hint, errors="replace")
            except Exception:
                pass
        return raw.decode("utf-8", errors="replace")

    @classmethod
    def _build_title(cls, marker: str, rest: str) -> str:
        """从章节标记 + 行尾内容生成干净标题。"""
        raw_tail = rest.strip()
        # 句末标点/过长都说明行尾是正文，必须在清理标点前判定，
        # 否则“第三章 1号基地……大典。”会被剥掉句号后误当成标题
        if not raw_tail or len(raw_tail) > cls.MAX_TITLE_LEN or cls._SENTENCE_END.search(raw_tail):
            return marker

        tail = raw_tail.lstrip(" \t，,、：:")
        while tail:
            last = tail[-1]
            if last in cls._BRACKET_PAIRS and cls._BRACKET_PAIRS[last] in tail[:-1]:
                break
            if last in cls._TRAILING_JUNK:
                tail = tail[:-1]
                continue
            break
        if not tail:
            return marker

        # 括号/范围符紧跟标记时不额外插空格：引子（一）、第1节~第2节
        if tail[0] in "~～-—（(【「『《":
            return marker + tail
        return f"{marker} {tail}"

    def split_by_chapters(self, file_path: str) -> List[Dict[str, str]]:
        """按章节标记切分，返回顺序与原文一致。"""
        content = self._read_text(file_path)

        chapters: List[Dict[str, str]] = []
        matches = []
        offset = 0
        for line in content.splitlines(keepends=True):
            stripped = line.lstrip(self._LEADING_DECOR)
            skip = len(line) - len(stripped)
            m = self._MARKER_RE.match(stripped)
            if m:
                title = self._build_title(m.group(0), stripped[m.end():])
                matches.append((offset + skip, offset + len(line), title))
            offset += len(line)

        if not matches:
            # 没有章节标记时按字数粗略切分（兜底），同样保持原顺序
            chunk_size = 5000
            for i in range(0, len(content), chunk_size):
                chapters.append({
                    "title": f"第{i // chunk_size + 1}部分",
                    "content": content[i:i + chunk_size],
                })
            return chapters

        chapters = []
        for i, (start_pos, _, title) in enumerate(matches):
            end_pos = matches[i + 1][0] if i + 1 < len(matches) else len(content)
            chapters.append({
                "title": title,
                "content": content[start_pos:end_pos].strip(),
            })
        return chapters

    def extract_metadata(self, file_path: str) -> Dict[str, str]:
        """从文件名/文件头提取书名和作者。"""
        filename = os.path.basename(file_path)
        for ext in (".txt", ".TXT"):
            if filename.endswith(ext):
                filename = filename[:-len(ext)]
                break
        # 尝试去掉 UUID 前缀 (36字符 + _)
        if len(filename) > 37 and filename[36] == "_" and re.match(r"[0-9a-f-]{36}", filename[:36]):
            clean_title = filename[37:]
        else:
            clean_title = filename

        metadata = {"title": clean_title, "author": "Unknown"}

        try:
            with open(file_path, "r", encoding=self.detect_encoding(file_path), errors="ignore") as f:
                for _ in range(50):
                    line = f.readline().strip()
                    if not line:
                        continue

                    author_match = re.search(r"作者[:：]\s*(.*)", line)
                    if author_match:
                        metadata["author"] = author_match.group(1).strip()

                    title_match = re.search(r"书名[:：]\s*(.*)", line)
                    if title_match:
                        metadata["title"] = title_match.group(1).strip()
        except Exception:
            pass

        return metadata
