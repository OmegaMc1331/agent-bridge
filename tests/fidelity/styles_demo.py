import sys

ESC = "\x1b"
COLS = 100


def sgr(*codes):
    return f"{ESC}[{';'.join(str(code) for code in codes)}m"


def main():
    out = []
    out.append(f"{sgr(1)}styles fidelity{sgr(22)}\r\n")
    for row in range(36):
        out.append(f"{sgr(1)}bold {row:02}{sgr(22)} {sgr(2)}faint{sgr(22)} ")
        out.append(f"{sgr(2)}faint{sgr(22)}{sgr(1)}bold{sgr(22)} {sgr(1)}bold{sgr(22)}{sgr(2)}faint{sgr(22)} ")
        out.append(f"{sgr(1)}{sgr(4)}{sgr(7)} selected {sgr(27)}{sgr(24)}{sgr(22)} ")
        out.append(f"{sgr(4)}under {sgr(1)}{sgr(7)}line{sgr(0)} {sgr(3)}italic{sgr(23)} {sgr(9)}struck{sgr(29)}\r\n")

    out.append(f"{ESC}[?1049h{ESC}[H{ESC}[2J")
    for frame in range(12):
        out.append(f"{ESC}[?2026h{ESC}[H")
        for row in range(1, 26):
            selected = row == 3 + frame % 20
            prefix = sgr(1, 4, 7) if selected else sgr(2) if row % 3 == 0 else sgr(1) if row % 3 == 1 else ""
            out.append(f"{ESC}[{row};1H{prefix} item {row:02} frame {frame:02} {sgr(0)}{ESC}[K")
        out.append(f"{ESC}[27;1H{sgr(2)}  ? for shortcuts{sgr(22)}{ESC}[K{ESC}[28;3H")
        out.append(f"{ESC}[?2026l")
    out.append(f"{ESC}[?2026h{ESC}[1;1H{sgr(1)} an update still being drawn {sgr(22)}")
    sys.stdout.buffer.write("".join(out).encode("utf-8"))


main()
