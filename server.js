const express = require('express');
const cors = require('cors');
const path = require('path');
const puppeteer = require('puppeteer');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-memory store for manual PRO document orders (replace with Supabase/MongoDB in production)
const ordersDB = new Map();

/**
 * POST /api/check-exit-reentry
 * Fetches live Exit & Re-Entry Visa data from vv.muqeem.sa
 * Body: { iqamaNumber, crossMatchType: 'visaNumber' | 'passportNumber' | 'birthDate', crossMatchValue }
 */
app.post('/api/check-exit-reentry', async (req, res) => {
  const { iqamaNumber, crossMatchType, crossMatchValue } = req.body;

  if (!iqamaNumber || !crossMatchValue) {
    return res.status(400).json({ error: 'Iqama Number and Cross-Match value are required.' });
  }

  let browser;
  try {
    // OPTION 1: If you obtain an official Tamreer.sa B2B API key, uncomment and use direct fetch:
    /*
    if (process.env.TAMREER_API_KEY) {
      const apiRes = await fetch('https://api.tamreer.sa/v1/visa/verify', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.TAMREER_API_KEY}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ iqamaNumber, [crossMatchType]: crossMatchValue })
      });
      const liveData = await apiRes.json();
      return res.json({ success: true, source: 'Tamreer API', data: liveData });
    }
    */

    // OPTION 2: Live Headless Browser Query to Muqeem Public Visa Validity (vv.muqeem.sa)
    browser = await puppeteer.launch({
      headless: 'new',
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage']
    });

    const page = await browser.newPage();
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
    );

    // Intercept the JSON response returned by Muqeem's internal verification endpoint
    let muqeemJsonPayload = null;
    page.on('response', async (response) => {
      const url = response.url();
      if (url.includes('visa-validity') || url.includes('verify') || url.includes('api')) {
        try {
          const contentType = response.headers()['content-type'] || '';
          if (contentType.includes('application/json')) {
            const json = await response.json();
            if (json && (json.iqamaNumber || json.visaNumber || json.returnBeforeGre || json.fullName)) {
              muqeemJsonPayload = json;
            }
          }
        } catch (_) {}
      }
    });

    await page.goto('https://vv.muqeem.sa/', { waitUntil: 'networkidle2', timeout: 30000 });

    // Switch to English if available
    const langBtn = await page.$('button[aria-label*="English"], a[href*="en"], .lang-switch');
    if (langBtn) await langBtn.click().catch(() => {});

    // Fill Iqama Number & Cross-Match Field (selectors adapt to vv.muqeem.sa form inputs)
    const inputs = await page.$$('input[type="text"], input[type="number"]');
    if (inputs.length >= 2) {
      await inputs[0].type(String(iqamaNumber).trim(), { delay: 40 });
      await inputs[1].type(String(crossMatchValue).trim(), { delay: 40 });
    }

    // Submit form
    const submitBtn = await page.$('button[type="submit"], button.btn-primary');
    if (submitBtn) {
      await submitBtn.click();
      await page.waitForTimeout(4000);
    }

    await browser.close();

    if (muqeemJsonPayload) {
      return res.json({
        success: true,
        source: 'Muqeem Live Portal',
        data: muqeemJsonPayload
      });
    }

    // If vv.muqeem.sa requires manual CAPTCHA challenge on server IP, inform frontend cleanly
    return res.status(422).json({
      success: false,
      requiresOfficialRedirect: true,
      officialUrl: 'https://vv.muqeem.sa/',
      message: 'Muqeem security challenge triggered. Complete verification directly on Muqeem or configure Tamreer API key.'
    });
  } catch (err) {
    if (browser) await browser.close();
    return res.status(500).json({
      success: false,
      requiresOfficialRedirect: true,
      officialUrl: 'https://vv.muqeem.sa/',
      error: err.message
    });
  }
});

/**
 * POST /api/orders & GET /api/orders/:id
 * Real order tracking endpoints for PRO document services
 */
app.post('/api/orders', (req, res) => {
  const id = 'IQP-' + Math.floor(1000 + Math.random() * 9000);
  const order = {
    id,
    ...req.body,
    status: 'Processing',
    createdAt: new Date().toISOString()
  };
  ordersDB.set(id, order);
  res.json({ success: true, order });
});

app.get('/api/orders/:id', (req, res) => {
  const order = ordersDB.get(req.params.id.toUpperCase());
  if (!order) return res.status(404).json({ error: 'Order not found' });
  res.json({ success: true, order });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
