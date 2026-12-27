"""The commands' option parser: an unknown option's error names the likely one."""

import argparse
import difflib

# What's guessed for an option and isn't spelled like it.
GUESSES = {"--size": "--screen", "--geometry": "--screen", "--resolution": "--screen"}
UNKNOWN = "unrecognized arguments: "


class Parser(argparse.ArgumentParser):
    def add_subparsers(self, **kw):
        return super().add_subparsers(parser_class=Subparser, **kw)

    def error(self, message):
        if message.startswith(UNKNOWN):
            message += self._near(message[len(UNKNOWN):].split())
        super().error(message)

    def _near(self, left):
        options = [o[2:] for a in self._actions if a.help != argparse.SUPPRESS
                   for o in a.option_strings if o.startswith("--")]
        found = []
        for name in (a.split("=")[0] for a in left if a.startswith("--")):
            guess = GUESSES.get(name, "")[2:]
            found += [guess] if guess in options else difflib.get_close_matches(name[2:], options, 1, 0.7)
        return f" (did you mean {', '.join(f'--{o}' for o in dict.fromkeys(found))}?)" if found else ""


class Subparser(Parser):
    """A subcommand's: it refuses what it doesn't know itself, as its parent,
    which would, doesn't know its options."""

    def parse_known_args(self, args=None, namespace=None):
        ns, left = super().parse_known_args(args, namespace)
        if left:
            self.error(UNKNOWN + " ".join(left))
        return ns, left
