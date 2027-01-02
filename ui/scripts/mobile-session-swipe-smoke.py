from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from threading import Thread
from pathlib import Path
import json, os
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[2] / 'mobile/.build/resources/mobile-ui'
session_id = "12345678-1234-4321-aaaa-123456789abc"
session = {"id":session_id,"workspace":"/fixture","title":"Fixture session","updated_at":"2027-01-01T10:00:00Z","turns":[],"generation":"fixture-generation","revision":1,"can_send":True}
class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(root), **kw)
    def do_GET(self):
        if self.path.startswith('/api/mobile/cli/'):
            path=self.path.split('?')[0]
            payload = {"projects":[{"path":"/fixture","name":"Fixture","folders":["/fixture"]}],"host":"Synthetic fixture","ready":True} if path.endswith('/projects') else {"sessions":[session]} if path.endswith('/sessions') else session
            self.send_response(200);self.send_header("Content-Type","application/json");self.end_headers();self.wfile.write(json.dumps(payload).encode())
        else:
            if self.path == '/': self.path = '/mobile.html'
            super().do_GET()
    def log_message(self,*args): pass

server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
Thread(target=server.serve_forever,daemon=True).start()
try:
    with sync_playwright() as p:
        browser=p.chromium.launch(executable_path=os.environ.get('CAGE_TEST_BROWSER_EXECUTABLE'))
        try:
            page=browser.new_page(viewport={"width":390,"height":844},is_mobile=True,has_touch=True,user_agent="Synthetic Cage Test CageMobile/1")
            page.set_default_timeout(8000)
            page.goto(f'http://127.0.0.1:{server.server_port}/')
            slide=page.locator('.session-slide')
            slide.wait_for(state='visible')
            page.wait_for_timeout(350)
            box=slide.bounding_box()
            width=slide.evaluate('e => e.getBoundingClientRect().width')
            slide.evaluate("""e=>{e.addEventListener('gotpointercapture', event=>{window.captureId=event.pointerId}); e.addEventListener('lostpointercapture', event=>{window.lostCapture=true});}""")
            x=box['x']+box['width']-55;y=box['y']+box['height']/2
            page.mouse.move(x,y); page.mouse.down(); page.mouse.move(x-85,y,steps=5)
            page.wait_for_function("window.captureId !== undefined")
            before_capture_loss=slide.evaluate('e=>e.getBoundingClientRect().width')
            assert before_capture_loss < width-60,(before_capture_loss,width)
            slide.evaluate('e => e.releasePointerCapture(window.captureId)')
            page.mouse.move(x-85,y+200)
            page.mouse.up()
            page.wait_for_function('window.lostCapture === true')
            page.wait_for_timeout(300)
            after_capture_loss=slide.evaluate('e=>e.getBoundingClientRect().width')
            actions_hidden=page.locator('.session-actions').evaluate('e=>e.hidden')
            print(f'initial={width}, dragging={before_capture_loss}, after capture loss={after_capture_loss}, actions hidden={actions_hidden}')
            assert abs(after_capture_loss-width) < 1 and actions_hidden, 'Cancelled swipe left row partially revealed'
            # Ordinary completed swipe still reveals controls.
            page.mouse.move(x,y);page.mouse.down();page.mouse.move(x-90,y,steps=6);page.mouse.up()
            page.wait_for_timeout(300)
            assert page.locator('.session-actions').evaluate('e=>!e.hidden')
            assert abs(slide.evaluate('e=>e.getBoundingClientRect().width')-(width-120)) < 1
            # Close via Escape, then click a normal session.
            slide.locator('.session-select').press('Escape')
            page.wait_for_timeout(300)
            assert page.locator('.session-actions').evaluate('e=>e.hidden')
            # A touch implicitly captures to the pressed child. Moving that capture to
            # the row bubbles the child's lostpointercapture, which must not cancel.
            slide.evaluate("""e=>{e.addEventListener('lostpointercapture', event=>{if(event.pointerType==='touch' && event.target!==e) window.childLostCapture=true});}""")
            assert page.evaluate("([x,y])=>Boolean(document.elementFromPoint(x,y)?.closest('.session-select'))",[x,y])
            cdp=page.context.new_cdp_session(page)
            cdp.send('Input.dispatchTouchEvent',{"type":"touchStart","touchPoints":[{"x":x,"y":y}]})
            for step in range(1,7):
                cdp.send('Input.dispatchTouchEvent',{"type":"touchMove","touchPoints":[{"x":x-15*step,"y":y}]})
            cdp.send('Input.dispatchTouchEvent',{"type":"touchEnd","touchPoints":[]})
            page.wait_for_function('window.childLostCapture === true')
            page.wait_for_timeout(300)
            assert page.locator('.session-actions').evaluate('e=>!e.hidden'), 'Touch swipe from child button did not reveal actions'
            assert abs(slide.evaluate('e=>e.getBoundingClientRect().width')-(width-120)) < 1
            print('Touch swipe from child button passed')
            slide.locator('.session-select').press('Escape')
            page.wait_for_timeout(300)
            assert page.locator('.session-actions').evaluate('e=>e.hidden')
            slide.locator('.session-select').click()
            page.wait_for_function(f"history.state?.cageCLI?.session === '{session_id}'")
            print('Normal swipe, Escape dismissal, and session selection passed')
        finally: browser.close()
finally: server.shutdown()
