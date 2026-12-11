# Browser test of the Phase 2 screens on the demo build (served on :4177 with the artifact CSP).
import asyncio, io
from PIL import Image
from playwright.async_api import async_playwright
import os
OUT = os.environ.get('SHOTS', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'shots')); os.makedirs(OUT, exist_ok=True)
URL = os.environ.get('DEMO_URL', 'http://localhost:4177/index.html')

def jpeg(color):
    b = io.BytesIO(); Image.new('RGB', (640, 480), color).save(b, 'JPEG'); return b.getvalue()

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(); pg = await b.new_page(viewport={'width': 1280, 'height': 900})
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        await pg.goto(URL)
        await pg.wait_for_selector('text=Find customer', timeout=90000)
        await pg.add_style_tag(content='.topbar{position:static!important}')

        # 1. Inbox: unread badge, open, reply
        badge = pg.locator('nav a:has-text("Messages") .badge')
        await badge.wait_for(timeout=10000)
        print('unread badge:', await badge.inner_text())
        await pg.click('nav >> text=Messages'); await pg.wait_for_selector('h1:has-text("Customer messages")')
        await pg.click('button.hit:has-text("Lim Wei Jie")')
        await pg.wait_for_selector('text=Saturday at 10am')
        await pg.fill('input[aria-label="Reply"]', 'Yes, Saturday 10am is fine. See you then!')
        await pg.click('form button:has-text("Send")')
        await pg.wait_for_selector('text=Saturday 10am is fine')
        await pg.screenshot(path=f'{OUT}/20_inbox.png')
        await pg.wait_for_timeout(300)
        print('badge gone after reading:', await pg.locator('nav a:has-text("Messages") .badge').count() == 0)

        # 2. Counter profile: offers switch
        await pg.click('nav >> text=Customers'); await pg.fill('#search', 'Lim'); await pg.click('button.hit:has-text("Lim")')
        box = pg.locator('label:has-text("Customer agreed to get offers") input')
        print('Lim agreed to offers (from his page):', await box.is_checked())

        # 3. Customer page: buy online, chat, offers
        await pg.click('button:has-text("Customer page & QR")'); await pg.click('button:has-text("Preview")')
        await pg.wait_for_selector('section[aria-label="Buy a package"]')
        pk_before = await pg.locator(r'text=/of \d+ left/').count()
        await pg.locator('section[aria-label="Buy a package"] button:has-text("Buy")').first.click()
        await pg.wait_for_selector('text=waiting for payment')
        await pg.click('button:has-text("Demo: complete the payment")')
        await pg.wait_for_selector('text=Your new package is on your account')
        await pg.wait_for_timeout(500)
        print('customer bought online; package cards before/after:', pk_before, await pg.locator(r'text=/of \d+ left/').count())
        await pg.click('button:has-text("Message us")')
        await pg.wait_for_selector('section[aria-label="Messages"] >> text=Saturday 10am is fine')
        await pg.fill('input[aria-label="Your message"]', 'Thanks!'); await pg.click('section[aria-label="Messages"] button:has-text("Send")')
        await pg.wait_for_selector('section[aria-label="Messages"] >> text=Thanks!')
        print('customer chat both ways: ok')
        await pg.screenshot(path=f'{OUT}/21_customer_page.png', full_page=True)
        offers = pg.locator('label:has-text("Send me offers") input')
        await offers.uncheck(); await pg.wait_for_timeout(300)

        # 4. Queue photos
        await pg.click('nav >> text=Wash queue'); await pg.wait_for_selector('article:has-text("BKR2024")')
        art = pg.locator('article:has-text("BKR2024")')
        await art.locator('input[type=file]').set_input_files(files=[{'name': 'front.jpg', 'mimeType': 'image/jpeg', 'buffer': jpeg((200, 30, 30))}, {'name': 'side.jpg', 'mimeType': 'image/jpeg', 'buffer': jpeg((30, 30, 200))}])
        await art.locator('img').nth(1).wait_for(timeout=10000)
        print('drop-off photos on the card:', await art.locator('img').count())
        await art.screenshot(path=f'{OUT}/22_queue_photos.png')

        # 5. Manager: marketing
        await pg.select_option('#who', label='Manager (PIN 2468)')
        await pg.click('nav >> text=Marketing'); await pg.wait_for_selector('h1:has-text("Marketing")')
        await pg.click('button:has-text("Everyone who agreed to offers")'); await pg.click('button:has-text("Show who")')
        await pg.wait_for_selector('th:has-text("Customer (")')
        print('audience (Lim switched offers off, so not in it):', await pg.locator('th:has-text("Customer (")').inner_text(), '| Lim listed:', await pg.locator('td:has-text("Lim Wei Jie")').count())
        await pg.fill('#mk-name', 'December comeback offer')
        await pg.click('button:has-text("Create campaign")'); await pg.wait_for_selector('text=Campaign "December comeback offer" created')
        await pg.wait_for_selector('text=Send all through WhatsApp Business')
        n_wa = await pg.locator('a:has-text("Send on WhatsApp")').count()
        href = await pg.locator('a:has-text("Send on WhatsApp")').first.get_attribute('href')
        print('one-by-one WhatsApp links:', n_wa, '| link ok:', href.startswith('https://wa.me/60') and 'text=' in href)
        await pg.locator('button:has-text("Skip")').first.click(); await pg.wait_for_timeout(300)
        await pg.click('button:has-text("Send all through WhatsApp Business")'); await pg.wait_for_selector('text=/\\d+ sent/')
        print('API send:', await pg.locator('.notice.ok.small').inner_text())
        await pg.screenshot(path=f'{OUT}/23_marketing.png', full_page=True)

        # 6. Cameras
        await pg.click('nav >> text=Cameras'); await pg.wait_for_selector('h1:has-text("Cameras")')
        await pg.wait_for_selector('td:has-text("PKR7781")')
        print('flagged (no sale):', await pg.locator('section:has-text("Washed with no sale") tbody tr').count(), '| plate reads:', await pg.locator('section:has-text("Plate reads") tbody tr').count())
        await pg.fill('#sim-plate', 'ABC 1239'); await pg.click('button:has-text("Simulate a plate read")'); await pg.wait_for_selector('text=Plate read recorded')
        print('simulated read shows customer:', await pg.locator('tr:has-text("ABC1239")').first.inner_text())
        await pg.screenshot(path=f'{OUT}/24_cameras.png', full_page=True)
        print('manager cannot add cameras (no form):', await pg.locator('#nc-name').count() == 0)

        # 7. Owner adds a camera; counter cannot see Marketing/Cameras
        await pg.select_option('#who', label='Owner (PIN 1357)')
        await pg.click('nav >> text=Cameras'); await pg.fill('#nc-name', 'Bay 2 exit'); await pg.click('button:has-text("Exit")')
        await pg.click('button:has-text("Add camera")'); await pg.wait_for_selector('text=Camera added')
        print('owner added camera:', await pg.locator('b:has-text("Bay 2 exit")').count())
        await pg.select_option('#who', label='Counter staff')
        await pg.wait_for_timeout(500)
        print('counter nav has Marketing/Cameras:', await pg.locator('nav >> text=Marketing').count(), await pg.locator('nav >> text=Cameras').count())
        print('errors:', errs[:3])
        await b.close()
asyncio.run(main())
