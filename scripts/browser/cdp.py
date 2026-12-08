"""Tiny client for scripts/browser/cdp-bridge.mjs (see docs/runbooks/browser-automation.md). Usage:
  python cdp.py tabs <substring>          -> page tabs whose URL contains <substring> (never lists the others)
  python cdp.py attach <targetId>          -> prints sessionId (saved to .session)
  python cdp.py shot <out.png>             -> screenshot of the attached tab
  python cdp.py eval "<js expression>"     -> evaluates (awaits promises), prints JSON result
  python cdp.py click <x> <y>              -> real mouse click at CSS pixel coordinates
  python cdp.py nav <url>
"""
import base64, json, os, sys, time, urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SESSION_FILE = os.path.join(HERE, ".session")


def call(method, params=None, session=None):
    body = json.dumps({"method": method, "params": params or {}, "sessionId": session}).encode()
    with urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:9339", body, method="POST"), timeout=130) as r:
        res = json.loads(r.read())
    if "error" in res:
        raise SystemExit(f"CDP error: {res['error']}")
    return res["result"]


def session():
    return open(SESSION_FILE).read().strip()


cmd, args = sys.argv[1], sys.argv[2:]
if cmd == "tabs":
    for t in call("Target.getTargets")["targetInfos"]:
        if t["type"] == "page" and args[0] in t["url"]:
            print(t["targetId"], "|", t["title"][:60], "|", t["url"][:100])
elif cmd == "attach":
    sid = call("Target.attachToTarget", {"targetId": args[0], "flatten": True})["sessionId"]
    call("Target.activateTarget", {"targetId": args[0]})
    open(SESSION_FILE, "w").write(sid)
    call("Page.enable", session=sid)
    call("Runtime.enable", session=sid)
    print(sid)
elif cmd == "shot":
    data = call("Page.captureScreenshot", {"format": "png"}, session())["data"]
    open(args[0], "wb").write(base64.b64decode(data))
    print(args[0])
elif cmd == "eval":
    r = call("Runtime.evaluate", {"expression": args[0], "awaitPromise": True, "returnByValue": True}, session())
    if "exceptionDetails" in r:
        print("EXC", r["exceptionDetails"].get("exception", {}).get("description", r["exceptionDetails"]))
    else:
        print(json.dumps(r["result"].get("value"), indent=1)[:6000])
elif cmd == "click":
    x, y = float(args[0]), float(args[1])
    for t in ("mouseMoved", "mousePressed", "mouseReleased"):
        call("Input.dispatchMouseEvent", {"type": t, "x": x, "y": y, "button": "left", "clickCount": 1}, session())
    print("clicked", x, y)
elif cmd == "clicktext":
    # real mouse click on the first visible button/link/label whose text matches the regex (case-insensitive)
    pt = call("Runtime.evaluate", {"expression": "(() => { const re = new RegExp(%s, 'i'); const el = [...document.querySelectorAll('button,a,[role=button],[role=option],[role=radio],label')].find(e => re.test((e.innerText||e.getAttribute('aria-label')||'').trim()) && e.getBoundingClientRect().width > 0); if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]; })()" % json.dumps(args[0]), "returnByValue": True}, session())["result"].get("value")
    if not pt:
        raise SystemExit("no match")
    for t in ("mouseMoved", "mousePressed", "mouseReleased"):
        call("Input.dispatchMouseEvent", {"type": t, "x": pt[0], "y": pt[1], "button": "left", "clickCount": 1}, session())
    print("clicked", args[0])
elif cmd == "type":
    call("Input.insertText", {"text": args[0]}, session())
    print("typed")
elif cmd == "nav":
    call("Page.navigate", {"url": args[0]}, session())
    time.sleep(4)
    print("navigated")
