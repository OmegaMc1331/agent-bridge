import sys

ESC = "\x1b"
COLS = 100


def rgb(red, green, blue, background=False):
    return f"{ESC}[{48 if background else 38};2;{red};{green};{blue}m"


def main():
    out = []
    out.append(f"{ESC}[1mtruecolor fidelity{ESC}[0m\r\n")
    for row in range(40):
        line = []
        for col in range(COLS - 4):
            red = (col * 255) // (COLS - 5)
            green = (row * 255) // 39
            blue = 255 - red
            line.append(rgb(red, green, blue, True) + rgb(255 - red, 255 - green, blue) + chr(0x41 + (col + row) % 26))
        out.append("".join(line) + f"{ESC}[0m\r\n")
    out.append(
        f"{rgb(10, 10, 10, True)}{rgb(238, 238, 238)} panel {ESC}[1;4mbold underline{ESC}[22;24m "
        f"{rgb(128, 128, 128)}grey {ESC}[38:2::255:128:0mcolon form{ESC}[38;5;208m indexed{ESC}[0m\r\n"
    )

    out.append(f"{ESC}[?1049h{ESC}[H{rgb(10, 10, 10, True)}{ESC}[2J")
    out.append(f"{ESC}[1;1H{rgb(30, 30, 30, True)}{rgb(255, 255, 255)}{' opencode-like panel':<{COLS}}")
    for row in range(3, 20):
        out.append(f"{ESC}[{row};3H{rgb(10, 10, 10, True)}{rgb(128, 128, 128)}│ ")
        out.append(f"{rgb(67, 67, 67, True)}{rgb(238, 238, 238)}message {row:02}{ESC}[K")
    out.append(f"{ESC}[22;1H{rgb(250, 178, 131, True)}{rgb(10, 10, 10)}{ESC}[1m BUILD {ESC}[22m")
    out.append(f"{rgb(40, 40, 40, True)}{rgb(255, 255, 255)} working tree clean {ESC}[K")
    out.append(f"{ESC}[28;3H{rgb(10, 10, 10, True)}{rgb(238, 238, 238)}> {ESC}[0m")
    sys.stdout.buffer.write("".join(out).encode("utf-8"))


main()
