"""What the pages walk and findings make have in common."""

import base64
import hashlib

from .session import SessionError

STYLE = """
:root { color-scheme: light dark; --back: #fff; --fore: #1c1c1e; --soft: #56565c; --card: #f3f3f5; --line: #85858c; --link: #0a56b8; --bad: #a61b1b; --good: #17652f; --onfore: #fff }
@media (prefers-color-scheme: dark) { :root { --back: #131315; --fore: #ececef; --soft: #aeaeb6; --card: #212124; --line: #7c7c85; --link: #86b7ff; --bad: #ff9c94; --good: #86d99c; --onfore: #131315 } }
* { box-sizing: border-box }
body { margin: 0 auto; max-width: 1500px; padding: 12px; font: 1rem/1.45 system-ui, sans-serif; color: var(--fore); background: var(--back); overflow-wrap: anywhere }
h1 { font-size: 1.4rem; line-height: 1.2; margin: 4px 0 8px } h2 { font-size: 1.15rem; margin: 18px 0 8px } h3 { font-size: 1rem; margin: 0 } p { margin: 6px 0 }
a { color: var(--link) } a:focus-visible, .wide:focus-visible { outline: 3px solid var(--link); outline-offset: 2px } small { color: var(--soft); font-size: .875rem; font-weight: 400 }
.cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 340px), 1fr)); gap: 12px }
.card { border: 2px solid var(--bad); border-radius: 10px; padding: 10px 12px } .card.off { border: 2px dashed var(--line) }
img { display: block; max-width: 100%; border: 1px solid var(--line); margin-top: 8px } .card img { max-height: 420px } td img { max-height: 120px; max-width: 160px }
.is { display: inline-block; padding: 1px 8px; border-radius: 6px; font-weight: 600; white-space: nowrap; border: 2px solid var(--good); color: var(--good) }
.is.broken { border-color: var(--bad); background: var(--bad); color: var(--onfore) } .is.major { border-color: var(--bad); color: var(--bad) } .is.off { border: 2px dashed var(--fore); color: var(--fore) }
.wide { overflow-x: auto } table { border-collapse: collapse; width: 100% }
th, td { border: 1px solid var(--line); padding: 8px; text-align: left; vertical-align: top; min-width: 130px } thead th { background: var(--card) }
"""


def shell(title, style, body):
    """A page with no script, that loads nothing but what's beside it."""
    digest = base64.b64encode(hashlib.sha256(style.encode()).digest()).decode()
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' file:; style-src 'sha256-{digest}'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title}</title>
<style>{style}</style>
</head>
<body>
{body}
</body>
</html>
"""


def fresh(out):
    """A new or empty folder, so that nothing of anybody's is written over."""
    try:
        out.mkdir(parents=True, exist_ok=True)
        if any(out.iterdir()):
            raise SessionError(f"{out} isn't empty")
    except OSError as e:
        raise SessionError(f"{out}: {e.strerror}") from None
