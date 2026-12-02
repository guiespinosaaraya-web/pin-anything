import re
from collections import Counter

WORD = re.compile(r"[^\W\d_]+(?:'[^\W\d_]+)?")


def words(text):
    """Words in lower case. Apostrophes inside a word are kept: don't, it's."""
    return [w.lower() for w in WORD.findall(text)]


def count(text):
    return {
        "lines": len(text.splitlines()),
        "words": len(words(text)),
        "characters": len(text),
    }


def top(text, n):
    """The n most common words, most common first, ties in alphabetical order."""
    counts = Counter(words(text))
    return sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:n]
