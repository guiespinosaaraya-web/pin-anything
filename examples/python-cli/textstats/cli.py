import argparse
import json
import sys

from textstats import stats


def read(path):
    if path == "-":
        return sys.stdin.read()
    with open(path, encoding="utf-8") as f:
        return f.read()


def main(argv=None):
    parser = argparse.ArgumentParser(prog="textstats", description="Count lines and words, and find the most common words.")
    sub = parser.add_subparsers(dest="command", required=True)
    p_count = sub.add_parser("count", help="count lines, words and characters")
    p_count.add_argument("file", help="a text file, or - for standard input")
    p_count.add_argument("--json", action="store_true", help="print JSON")
    p_top = sub.add_parser("top", help="show the most common words")
    p_top.add_argument("file", help="a text file, or - for standard input")
    p_top.add_argument("-n", type=int, default=5, help="how many words (default 5)")
    p_top.add_argument("--json", action="store_true", help="print JSON")
    args = parser.parse_args(argv)

    try:
        text = read(args.file)
    except FileNotFoundError:
        print(f"textstats: no such file: {args.file}", file=sys.stderr)
        return 2

    if args.command == "count":
        result = stats.count(text)
        if args.json:
            print(json.dumps(result))
        else:
            print(f"{result['lines']} lines, {result['words']} words, {result['characters']} characters")
        return 0

    if args.n < 1:
        print("textstats: -n must be at least 1", file=sys.stderr)
        return 2
    pairs = stats.top(text, args.n)
    if args.json:
        print(json.dumps([{"word": w, "count": c} for w, c in pairs]))
    else:
        width = max((len(w) for w, _ in pairs), default=0)
        for w, c in pairs:
            print(f"{w.ljust(width)}  {c}")
    return 0
