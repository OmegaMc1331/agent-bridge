import curses
import sys
import time


def main(screen):
    curses.start_color()
    curses.use_default_colors()
    for index, color in enumerate(
        [curses.COLOR_RED, curses.COLOR_GREEN, curses.COLOR_YELLOW, curses.COLOR_BLUE, curses.COLOR_CYAN],
        start=1,
    ):
        curses.init_pair(index, color, -1)
    curses.init_pair(6, curses.COLOR_BLACK, curses.COLOR_WHITE)
    curses.curs_set(1)
    height, width = screen.getmaxyx()

    screen.box()
    screen.addstr(0, 2, " curses fidelity ", curses.A_BOLD | curses.color_pair(3))
    for row in range(1, 6):
        screen.addstr(row, 2, f"pair {row}: ", curses.color_pair(row))
        screen.addstr("bold ", curses.color_pair(row) | curses.A_BOLD)
        screen.addstr("reverse ", curses.color_pair(row) | curses.A_REVERSE)
        screen.addstr("underline", curses.color_pair(row) | curses.A_UNDERLINE)
    screen.hline(7, 1, curses.ACS_HLINE, width - 2)
    screen.addstr(8, 2, "wide: 漢字 かな 🙂 accents: éàü", curses.color_pair(4))
    screen.refresh()
    time.sleep(0.2)

    log = curses.newwin(height - 12, width - 4, 10, 2)
    log.scrollok(True)
    for line in range(60):
        log.addstr(f"log line {line:02d} " + "." * (line % 30) + "\n", curses.color_pair(line % 5 + 1))
        log.refresh()
        time.sleep(0.01)

    status = curses.newwin(1, width, height - 1, 0)
    status.bkgd(" ", curses.color_pair(6))
    status.addstr(0, 1, "status: done", curses.color_pair(6) | curses.A_BOLD)
    status.refresh()
    screen.move(9, 4)
    screen.refresh()
    time.sleep(0.3)
    screen.getch()


curses.wrapper(main)
sys.stdout.write("curses demo finished\n")
