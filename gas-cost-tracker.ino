/*
  Energy spend gauge
  Arduino Uno WiFi Rev2 + Waveshare 2.8inch TFT Touch Shield (ST7789V / XPT2046)

  Polls http://192.168.1.108:8591/api/today once a minute.

    Left half  : arc gauge of today's grand_total_pence against a daily budget
    Right half : grand_total_pence for the selected period, formatted as GBP,
                 with a button underneath that cycles
                 today -> week -> month -> year -> today ...

  The gauge always shows today. The right-hand readout shows whichever period
  is selected; the selected period is also polled every minute and is fetched
  straight away when you tap the button.

  Board:     Arduino Uno WiFi Rev2 (Arduino megaAVR Boards package)
  Libraries: WiFiNINA, ArduinoHttpClient, Adafruit GFX Library,
             Adafruit ST7735 and ST7789 Library, XPT2046_Touchscreen
             (all via Library Manager)

  Shield jumpers: the Uno WiFi Rev2 only has SPI on its ICSP header, so
  SB1, SB2 and SB3 on the shield must be OPEN.
*/

#include <SPI.h>
#include <WiFiNINA.h>
#include <ArduinoHttpClient.h>
#include <Adafruit_GFX.h>
#include <Adafruit_ST7789.h>
#include <XPT2046_Touchscreen.h>
#include "gas_icon.h"   // RGB565 icon shown in the centre of the gauge (see make_icon.py)

// ---- Configuration ----
const char WIFI_SSID[] = "2";
const char WIFI_PASS[] = "themanor";

const char API_HOST[] = "192.168.1.108";
const int  API_PORT   = 8591;

const float BUDGET_PENCE = 300.0f;               // gauge maximum (daily budget)
const unsigned long POLL_INTERVAL_MS = 60000;    // poll every minute
const unsigned long HTTP_TIMEOUT_MS  = 10000;

// Periods the button cycles through (first entry is the startup view)
const uint8_t NUM_PERIODS = 4;
const char* const PERIOD_PATH[NUM_PERIODS]  = {"/api/today", "/api/week", "/api/month", "/api/year"};
const char* const PERIOD_LABEL[NUM_PERIODS] = {"today", "this week", "this month", "this year"};
const char* const PERIOD_SHORT[NUM_PERIODS] = {"today", "week", "month", "year"};

// ---- Display pins (fixed by the Waveshare shield) ----
#define TFT_CS  10
#define TFT_DC   7
#define TFT_BL   9  // backlight (HIGH = on)
#define TP_CS    4  // XPT2046 touch controller chip select
#define SD_CS    5  // microSD slot; unused, kept deselected

// ---- Screen / touch setup ----
#define TFT_ROTATION    3    // landscape: 320 x 240
#define TOUCH_ROTATION  1
const int16_t SCREEN_W = 320;
const int16_t SCREEN_H = 240;

// Raw XPT2046 range -> screen pixels. If taps land in the wrong place, set
// TOUCH_DEBUG to 1, open the Serial Monitor, and adjust these (swapping a
// MIN and MAX flips that axis).
const int TOUCH_X_MIN = 3800, TOUCH_X_MAX = 200;
const int TOUCH_Y_MIN = 200, TOUCH_Y_MAX = 3800;
#define TOUCH_DEBUG 0

// ---- Colours (RGB565) ----
const uint16_t COL_BG     = ST77XX_BLACK;
const uint16_t COL_TEXT   = ST77XX_WHITE;
const uint16_t COL_DIM    = 0xC618;  // light grey
const uint16_t COL_TRACK  = 0x2945;  // dark grey gauge track
const uint16_t COL_OK     = ST77XX_GREEN;
const uint16_t COL_WARN   = 0xFD20;  // orange
const uint16_t COL_OVER   = ST77XX_RED;
const uint16_t COL_BUTTON = 0x02D9;  // blue

// ---- Layout ----
const int16_t GAUGE_CX = 80, GAUGE_CY = 108;
const int16_t GAUGE_R_OUT = 68, GAUGE_R_IN = 50;
const float   GAUGE_START = 135.0f;   // degrees, clockwise from +x (screen coords)
const float   GAUGE_SWEEP = 270.0f;

const int16_t RIGHT_CX = 240;         // centre of the right half
const int16_t BTN_X = 170, BTN_Y = 160, BTN_W = 140, BTN_H = 55;

// ---- Objects ----
Adafruit_ST7789 tft(TFT_CS, TFT_DC, -1);
XPT2046_Touchscreen ts(TP_CS);
WiFiClient wifi;
HttpClient http(wifi, API_HOST, API_PORT);

// ---- State ----
float pence[NUM_PERIODS];
bool  valid[NUM_PERIODS];
uint8_t selected = 0;
unsigned long nextPoll = 0;
unsigned long lastTapMs = 0;
bool wasTouching = false;

// Wrap-safe "has this millis() timestamp passed?" check
bool reached(unsigned long t) {
  return (long)(millis() - t) >= 0;
}

// ---------------------------------------------------------------------------
// Formatting / text helpers
// ---------------------------------------------------------------------------

// Pence -> "1,234.56" (no currency symbol; the pound sign is drawn separately)
void formatGBP(float p, char* out, size_t n) {
  if (p < 0) p = 0;
  long total = (long)(p + 0.5f);
  long pounds = total / 100;
  int rem = (int)(total % 100);

  char digits[12];
  snprintf(digits, sizeof(digits), "%ld", pounds);

  char* o = out;
  size_t len = strlen(digits);
  for (size_t i = 0; i < len; i++) {
    if (i > 0 && (len - i) % 3 == 0) *o++ = ',';
    *o++ = digits[i];
  }
  snprintf(o, n - (size_t)(o - out), ".%02d", rem);
}

// Draws text horizontally centred on cx. With pound = true a pound sign is
// drawn first; the built-in font is CP437, where the pound sign is 0x9C.
void drawCentered(const char* s, int16_t cx, int16_t y, uint8_t size, uint16_t color, bool pound = false) {
  int16_t chars = strlen(s) + (pound ? 1 : 0);
  int16_t w = chars * 6 * size;
  tft.setTextSize(size);
  tft.setTextColor(color);
  tft.setCursor(cx - w / 2, y);
  if (pound) tft.write(0x9C);
  tft.print(s);
}

// ---------------------------------------------------------------------------
// Drawing
// ---------------------------------------------------------------------------

// Draws a ring segment between two angles (degrees, clockwise, y-down)
void drawArc(float a0, float a1, uint16_t color) {
  const float step = 5.0f;
  const float toRad = 0.0174533f;
  for (float a = a0; a < a1 - 0.01f; a += step) {
    float b = min(a + step, a1);
    float bo = min(b + 0.8f, a1);  // slight overlap hides hairline cracks
    float ca = cos(a * toRad),  sa = sin(a * toRad);
    float cb = cos(bo * toRad), sb = sin(bo * toRad);

    int16_t x0 = GAUGE_CX + GAUGE_R_OUT * ca, y0 = GAUGE_CY + GAUGE_R_OUT * sa;
    int16_t x1 = GAUGE_CX + GAUGE_R_OUT * cb, y1 = GAUGE_CY + GAUGE_R_OUT * sb;
    int16_t x2 = GAUGE_CX + GAUGE_R_IN  * cb, y2 = GAUGE_CY + GAUGE_R_IN  * sb;
    int16_t x3 = GAUGE_CX + GAUGE_R_IN  * ca, y3 = GAUGE_CY + GAUGE_R_IN  * sa;

    tft.fillTriangle(x0, y0, x1, y1, x2, y2, color);
    tft.fillTriangle(x0, y0, x2, y2, x3, y3, color);
  }
}

void drawGauge() {
  float frac = valid[0] ? pence[0] / BUDGET_PENCE : 0.0f;
  float clamped = constrain(frac, 0.0f, 1.0f);
  float mid = GAUGE_START + clamped * GAUGE_SWEEP;
  uint16_t col = (frac < 0.6f) ? COL_OK : (frac < 0.9f ? COL_WARN : COL_OVER);

  if (clamped > 0.0f) drawArc(GAUGE_START, mid, col);
  if (clamped < 1.0f) drawArc(mid, GAUGE_START + GAUGE_SWEEP, COL_TRACK);

}

// Gas icon in the centre of the gauge. It never changes, so it is drawn once
// (from drawStatic) rather than on every gauge update.
void drawGaugeIcon() {
  tft.drawRGBBitmap(GAUGE_CX - GAS_ICON_W / 2, GAUGE_CY - GAS_ICON_H / 2,
                    GAS_ICON, GAS_ICON_W, GAS_ICON_H);
}

void drawReadout() {
  tft.fillRect(RIGHT_CX - 79, 0, 159, 150, COL_BG);

  char buf[24];
  bool pound = valid[selected];
  if (pound) formatGBP(pence[selected], buf, sizeof(buf));
  else strcpy(buf, "--");

  // Pick the largest text size that fits the 160px-wide half
  int16_t chars = strlen(buf) + (pound ? 1 : 0);
  uint8_t size = 5;
  while (size > 1 && chars * 6 * size > 150) size--;

  drawCentered(buf, RIGHT_CX, 100 - (8 * size) / 2, size, COL_TEXT, pound);
}

void drawButton() {
  tft.fillRoundRect(BTN_X, BTN_Y, BTN_W, BTN_H, 8, COL_BUTTON);
  char buf[16];
  snprintf(buf, sizeof(buf), "%s", PERIOD_LABEL[selected]);
  drawCentered(buf, BTN_X + BTN_W / 2, BTN_Y + (BTN_H - 16) / 2, 2, COL_TEXT);
}

void drawStatus(bool ok) {
  tft.fillCircle(SCREEN_W - 8, 8, 4, ok ? COL_OK : COL_OVER);
}

void showMessage(const char* msg) {
  tft.fillScreen(COL_BG);
  drawCentered(msg, SCREEN_W / 2, SCREEN_H / 2 - 8, 2, COL_TEXT);
}

void drawStatic() {
  tft.fillScreen(COL_BG);

  // Gauge scale labels under the ends of the arc
  char buf[24];
  int16_t endY = GAUGE_CY + (GAUGE_R_OUT * 7) / 10 + 8;
  int16_t endX = (GAUGE_R_OUT * 6) / 10;
  formatGBP(0, buf, sizeof(buf));
  formatGBP(BUDGET_PENCE, buf, sizeof(buf));

  drawGauge();
  drawGaugeIcon();
  drawReadout();
  drawButton();
}

// ---------------------------------------------------------------------------
// Networking
// ---------------------------------------------------------------------------

void connectWiFi() {
  if (WiFi.status() == WL_CONNECTED) return;

  Serial.print("Connecting to WiFi");
  unsigned long start = millis();
  WiFi.begin(WIFI_SSID, WIFI_PASS);

  while (WiFi.status() != WL_CONNECTED) {
    delay(500);
    Serial.print(".");
    if (millis() - start > 20000) {  // retry from scratch after 20s
      Serial.println("\nWiFi timeout, retrying");
      WiFi.disconnect();
      WiFi.begin(WIFI_SSID, WIFI_PASS);
      start = millis();
    }
  }
  Serial.print("\nConnected, IP: ");
  Serial.println(WiFi.localIP());
}

// GETs a period endpoint and extracts "grand_total_pence". The response is
// only a few hundred bytes, but scanning the stream for the one field we need
// is lighter on RAM and flash than a JSON parser on this board.
bool fetchPence(const char* path, float& out) {
  http.get(path);
  int status = http.responseStatusCode();
  if (status != 200) {
    Serial.print("GET ");
    Serial.print(path);
    Serial.print(" failed, HTTP ");
    Serial.println(status);
    http.stop();
    return false;
  }
  http.skipResponseHeaders();
  http.setTimeout(5000);  // Stream timeout used while scanning

  if (!http.find("\"grand_total_pence\"") || !http.find(":")) {
    Serial.println("grand_total_pence not found in response");
    http.stop();
    return false;
  }

  char num[16];
  size_t n = http.readBytesUntil('}', num, sizeof(num) - 1);  // atof stops at any ','
  num[n] = '\0';
  http.stop();

  const char* p = num;
  while (*p == ' ') p++;
  if (!(isdigit((unsigned char)*p) || *p == '-' || *p == '.')) {
    Serial.println("grand_total_pence was not a number");
    return false;
  }

  out = (float)atof(p);
  Serial.print(path);
  Serial.print(" -> ");
  Serial.print(out);
  Serial.println("p");
  return true;
}

// Fetches one period, stores it, and redraws whatever it affects
bool refresh(uint8_t i) {
  float v;
  if (!fetchPence(PERIOD_PATH[i], v)) return false;

  bool changed = !valid[i] || v != pence[i];
  pence[i] = v;
  valid[i] = true;

  if (changed) {
    if (i == 0) drawGauge();
    if (i == selected) drawReadout();
  }
  return true;
}

void pollNow() {
  if (WiFi.status() != WL_CONNECTED) {
    drawStatus(false);
    connectWiFi();
  }
  bool ok = refresh(0);                              // gauge: always today
  if (selected != 0) ok = refresh(selected) && ok;   // plus the selected period
  drawStatus(ok);
}

// ---------------------------------------------------------------------------
// Touch
// ---------------------------------------------------------------------------

bool readTouch(int16_t& x, int16_t& y) {
  if (!ts.touched()) return false;
  TS_Point p = ts.getPoint();
  x = map(p.x, TOUCH_X_MIN, TOUCH_X_MAX, 0, SCREEN_W);
  y = map(p.y, TOUCH_Y_MIN, TOUCH_Y_MAX, 0, SCREEN_H);
#if TOUCH_DEBUG
  Serial.print("touch raw ");
  Serial.print(p.x);
  Serial.print(",");
  Serial.print(p.y);
  Serial.print(" z=");
  Serial.print(p.z);
  Serial.print(" -> screen ");
  Serial.print(x);
  Serial.print(",");
  Serial.println(y);
#endif
  return true;
}

bool inButton(int16_t x, int16_t y) {
  const int16_t m = 8;  // forgiving hit margin
  return x >= BTN_X - m && x <= BTN_X + BTN_W + m &&
         y >= BTN_Y - m && y <= BTN_Y + BTN_H + m;
}

void handleTouch() {
  int16_t x, y;
  bool touching = readTouch(x, y);

  // Act once per press, with a short debounce
  if (touching && !wasTouching && inButton(x, y) && millis() - lastTapMs > 300) {
    lastTapMs = millis();
    selected = (selected + 1) % NUM_PERIODS;
    drawReadout();   // shows the cached value (or "--") straight away
    drawButton();

    if (selected != 0) {
      bool ok = (WiFi.status() == WL_CONNECTED) && refresh(selected);
      drawStatus(ok);
    }
  }
  wasTouching = touching;
}

// ---------------------------------------------------------------------------

void setup() {
  Serial.begin(115200);

  // Keep the SD slot off the SPI bus; switch the backlight on
  pinMode(SD_CS, OUTPUT);
  digitalWrite(SD_CS, HIGH);
  pinMode(TFT_BL, OUTPUT);
  digitalWrite(TFT_BL, HIGH);

  tft.init(240, 320);  // ST7789V
  tft.setRotation(TFT_ROTATION);
  tft.setTextWrap(false);

  ts.begin();
  ts.setRotation(TOUCH_ROTATION);

  if (WiFi.status() == WL_NO_MODULE) {
    showMessage("No WiFi module!");
    while (true) {}
  }

  showMessage("Connecting to WiFi...");
  connectWiFi();
  http.setHttpResponseTimeout(HTTP_TIMEOUT_MS);

  drawStatic();
  nextPoll = millis();  // poll immediately
}

void loop() {
  handleTouch();

  if (reached(nextPoll)) {
    // Fixed schedule so slow requests don't cause drift; if we fell more
    // than a full interval behind, resync
    nextPoll += POLL_INTERVAL_MS;
    if (reached(nextPoll)) nextPoll = millis() + POLL_INTERVAL_MS;
    pollNow();
  }

  delay(20);
}