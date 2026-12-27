package de.wetterkonsens.widget;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.zip.GZIPInputStream;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Abrufe und Auswertung, ohne Android-Klassen (dadurch am PC testbar). */
final class Data {
    static final String APP = "https://managerlol4.github.io/wetter-konsens/";
    static final String GAUGES = "https://raw.githubusercontent.com/ManagerLol4/wetter-konsens/pegel-daten/pegel.json";

    interface Http { String get(String url) throws IOException; }

    static String http(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(10000);
        c.setReadTimeout(15000);
        c.setRequestProperty("Accept-Encoding", "gzip"); // der Radardienst antwortet nur auf komprimierte Anfragen
        try (InputStream raw = c.getInputStream(); InputStream in = "gzip".equals(c.getContentEncoding()) ? new GZIPInputStream(raw) : raw) {
            ByteArrayOutputStream b = new ByteArrayOutputStream();
            byte[] buf = new byte[16384];
            for (int n; (n = in.read(buf)) > 0; ) b.write(buf, 0, n);
            return new String(b.toByteArray(), StandardCharsets.UTF_8);
        } finally {
            c.disconnect();
        }
    }

    static String enc(String s) {
        try { return URLEncoder.encode(s, "UTF-8"); } catch (java.io.UnsupportedEncodingException e) { throw new IllegalStateException(e); }
    }
    static String deg(double t) { return String.format(Locale.GERMANY, "%.1f°", t).replace('-', '−').replace("−0,0", "0,0"); }
    static String clock(long ms) { return DateTimeFormatter.ofPattern("HH:mm").withZone(ZoneId.of("Europe/Berlin")).format(Instant.ofEpochMilli(ms)); }

    /** Aktueller Messwert der gewählten Station: { t, name, ts }; null, wenn älter als 90 Minuten oder nicht erreichbar. */
    static JSONObject temp(JSONObject cfg, Http http, long now) {
        String sel = cfg.optString("sel");
        JSONObject r = null;
        try {
            if (sel.equals("pws")) r = pws(cfg.getJSONObject("pws"), http);
            else if (sel.startsWith("sc:")) r = sensor(sel, cfg.optString("topName"), http);
        } catch (IOException | JSONException e) { /* unten die DWD-Station */ }
        if (fresh(r, now)) return r;
        try { r = dwd(cfg, http); } catch (IOException | JSONException e) { r = null; }
        if (fresh(r, now)) return r;
        try { r = model(cfg, http); } catch (IOException | JSONException e) { r = null; }
        return fresh(r, now) ? r : null;
    }
    private static boolean fresh(JSONObject r, long now) { return r != null && now - r.optLong("ts") < 90 * 60000L; }
    private static JSONObject val(double t, String name, long ts) throws JSONException { return new JSONObject().put("t", t).put("name", name).put("ts", ts); }

    private static JSONObject pws(JSONObject p, Http http) throws IOException, JSONException {
        JSONObject o = new JSONObject(http.get("https://api.weather.com/v2/pws/observations/current?format=json&units=m&numericPrecision=decimal&stationId="
            + enc(p.getString("id")) + "&apiKey=" + enc(p.getString("key")))).getJSONArray("observations").getJSONObject(0);
        String name = p.optString("name");
        if (name.isEmpty()) name = o.isNull("neighborhood") ? p.getString("id") : o.optString("neighborhood");
        return val(o.getJSONObject("metric").getDouble("temp"), name, o.getLong("epoch") * 1000);
    }
    private static JSONObject sensor(String sel, String name, Http http) throws IOException, JSONException {
        JSONObject j = new JSONObject(http.get(APP + "data/sensors.json"));
        String[] p = sel.substring(3).split(",");
        JSONArray s = j.getJSONArray("s");
        for (int i = 0; i < s.length(); i++) {
            JSONArray a = s.getJSONArray(i);
            if (Math.abs(a.getDouble(0) - Double.parseDouble(p[0])) < 0.0006 && Math.abs(a.getDouble(1) - Double.parseDouble(p[1])) < 0.0006)
                return val(a.getDouble(2), name.isEmpty() ? "Private Station" : name, Instant.parse(j.getString("updated")).toEpochMilli() - a.optLong(5) * 60000);
        }
        return null;
    }
    private static JSONObject dwd(JSONObject cfg, Http http) throws IOException, JSONException {
        JSONObject j = new JSONObject(http.get("https://api.brightsky.dev/current_weather?max_dist=40000&lat=" + cfg.getDouble("lat") + "&lon=" + cfg.getDouble("lon")));
        JSONObject w = j.getJSONObject("weather");
        JSONArray src = j.getJSONArray("sources");
        String name = "";
        for (int i = 0; i < src.length(); i++) if (src.getJSONObject(i).optInt("id") == w.optInt("source_id")) name = src.getJSONObject(i).optString("station_name");
        return val(w.getDouble("temperature"), "DWD " + name, OffsetDateTime.parse(w.getString("timestamp")).toInstant().toEpochMilli());
    }
    private static JSONObject model(JSONObject cfg, Http http) throws IOException, JSONException {
        JSONObject c = new JSONObject(http.get("https://api.open-meteo.com/v1/forecast?current=temperature_2m&timeformat=unixtime&latitude=" + cfg.getDouble("lat") + "&longitude=" + cfg.getDouble("lon"))).getJSONObject("current");
        return val(c.getDouble("temperature_2m"), cfg.optString("name") + " (Vorhersage)", c.getLong("time") * 1000);
    }

    /** Regen in den nächsten 2 Stunden nach DWD-Radar, gleiche Regeln wie nowcast() in docs/core.js; null = keine Aussage (außerhalb Deutschlands).
     *  { text, bars: Regen je 5 Minuten, wet: regnet es gerade } */
    static JSONObject rain(JSONObject cfg, Http http, long now) throws IOException, JSONException {
        JSONObject j = new JSONObject(http.get("https://api.brightsky.dev/radar?distance=2000&format=plain&lat=" + cfg.getDouble("lat") + "&lon=" + cfg.getDouble("lon")
            + "&date=" + Instant.ofEpochMilli(now - 300000).toString().substring(0, 19) + "Z"));
        JSONObject at = j.optJSONObject("latlon_position");
        if (at == null) return null;
        int x = (int) Math.round(at.optDouble("x", -9)), y = (int) Math.round(at.optDouble("y", -9));
        if (x < 0 || y < 0) return null;
        JSONArray f = j.getJSONArray("radar");
        List<double[]> v = new ArrayList<>();
        for (int i = 0; i < f.length(); i++) {
            long t = OffsetDateTime.parse(f.getJSONObject(i).getString("timestamp")).toInstant().toEpochMilli();
            JSONArray g = f.getJSONObject(i).getJSONArray("precipitation_5");
            double s = 0; int n = 0;
            for (int a = Math.max(0, y - 1); a <= y + 1 && a < g.length(); a++)
                for (int b = Math.max(0, x - 1); b <= x + 1 && b < g.getJSONArray(a).length(); b++)
                    if (!g.getJSONArray(a).isNull(b)) { s += g.getJSONArray(a).getDouble(b); n++; }
            if (n > 0 && t > now - 300000) v.add(new double[] { t, s / n / 100 });
        }
        String s = rainText(v, now);
        if (s.isEmpty()) return null;
        JSONArray bars = new JSONArray();
        for (double[] p : v) bars.put(Math.round(p[1] * 100) / 100.0);
        return new JSONObject().put("text", s).put("bars", bars).put("wet", wet(v, 0) && wet(v, 1));
    }
    static String rainText(List<double[]> v, long now) {
        if (v.size() < 6) return "";
        int b = -1, last = v.size() - 1;
        for (int i = 0; i <= last && b < 0; i++) if (wet(v, i) && (i == last || wet(v, i + 1))) b = i;
        if (b < 0) return "Trocken bis mind. " + clock((long) v.get(last)[0]) + " Uhr";
        int e = b;
        for (int i = b; i <= last && i - e <= 3; i++) if (wet(v, i)) e = i;
        boolean open = e >= last - 2;
        String from = clock((long) v.get(b)[0]), to = clock((long) v.get(e)[0] + 300000);
        if (b == 0) return open ? "Regen, hält länger an" : "Regen bis " + to + " Uhr";
        return open ? "Regen ab " + from + " Uhr" : "Regen " + from + " bis " + to + " Uhr";
    }
    private static boolean wet(List<double[]> v, int i) { return i < v.size() && v.get(i)[1] >= 0.02; }

    private static final String[] MODELS = { "icon_seamless", "ecmwf_ifs025", "gfs_seamless", "meteofrance_seamless" };

    /** Nächste Stunden und Tageswerte, Mittel aus 4 Modellen: { off, h: [[Zeit, Grad, Symbol], …], lo, hi }. */
    static JSONObject hours(JSONObject cfg, Http http, long now) throws IOException, JSONException {
        JSONObject j = new JSONObject(http.get("https://api.open-meteo.com/v1/forecast?hourly=temperature_2m,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min&forecast_days=2&timezone=auto&timeformat=unixtime&models="
            + String.join(",", MODELS) + "&latitude=" + cfg.getDouble("lat") + "&longitude=" + cfg.getDouble("lon")));
        JSONObject h = j.getJSONObject("hourly"), d = j.getJSONObject("daily");
        JSONArray t = h.getJSONArray("time"), out = new JSONArray();
        for (int i = 0; i < t.length(); i++) {
            long ts = t.getLong(i) * 1000;
            double c = avg(h, "temperature_2m_", i);
            if (ts <= now - 3600000L || Double.isNaN(c)) continue;
            out.put(new JSONArray().put(ts).put(Math.round(c * 10) / 10.0).put(icon(codes(h, i), avg(h, "is_day_", i) >= 0.5)));
        }
        JSONObject r = new JSONObject().put("off", j.getInt("utc_offset_seconds")).put("h", out);
        double lo = avg(d, "temperature_2m_min_", 0), hi = avg(d, "temperature_2m_max_", 0);
        if (!Double.isNaN(lo) && !Double.isNaN(hi)) r.put("lo", lo).put("hi", hi);
        return r;
    }
    private static double avg(JSONObject h, String key, int i) {
        double s = 0; int n = 0;
        for (String m : MODELS) { JSONArray a = h.optJSONArray(key + m); if (a != null && !a.isNull(i)) { s += a.optDouble(i); n++; } }
        return n == 0 ? Double.NaN : s / n;
    }
    private static List<Integer> codes(JSONObject h, int i) {
        List<Integer> l = new ArrayList<>();
        for (String m : MODELS) { JSONArray a = h.optJSONArray("weather_code_" + m); if (a != null && !a.isNull(i)) l.add(a.optInt(i)); }
        return l;
    }
    /** Symbol nach Mehrheit der Modelle: Niederschlag, wenn mindestens die Hälfte ihn sieht. */
    static String icon(List<Integer> codes, boolean day) {
        int wet = 0, snow = 0, thunder = 0, fog = 0, sky = 0, n = codes.size();
        for (int c : codes) {
            if (c >= 95) thunder++;
            if (c >= 71 && c <= 77 || c == 85 || c == 86) snow++;
            if (c >= 51) wet++; else if (c == 45 || c == 48) { fog++; sky += 3; } else sky += c;
        }
        if (n == 0) return "cloud";
        if (thunder * 2 >= n) return "thunder";
        if (wet * 2 >= n) return snow * 2 >= wet ? "snow" : "rain";
        if (fog * 2 >= n) return "fog";
        double s = (double) sky / (n - wet);
        return s < 1 ? day ? "sun" : "moon" : s < 2.5 ? day ? "partly" : "partlynight" : "cloud";
    }
    static String theme(String icon, boolean day) {
        switch (icon) {
            case "thunder": return "thunder";
            case "snow": return "snow";
            case "rain": return "rain";
            case "sun": case "partly": return "clear";
            case "moon": case "partlynight": return "night";
            default: return day ? "cloud" : "nightcloud";
        }
    }

    /** Die gemerkten Pegel: { name, val, warn }. */
    static JSONArray gauges(JSONArray favs, Http http, long now) throws IOException, JSONException {
        JSONArray out = new JSONArray();
        Map<String, JSONObject> land = new HashMap<>(), wsv = new HashMap<>();
        StringBuilder ids = new StringBuilder();
        boolean any = false;
        for (int i = 0; i < favs.length(); i++) {
            String id = favs.getJSONObject(i).getString("id");
            if (id.startsWith("land-")) any = true; else ids.append(ids.length() > 0 ? "," : "").append(enc(id));
        }
        if (any) {
            JSONArray s = new JSONObject(http.get(GAUGES)).getJSONArray("s");
            for (int i = 0; i < s.length(); i++) land.put("land-" + s.getJSONObject(i).getString("id"), s.getJSONObject(i));
        }
        if (ids.length() > 0) {
            JSONArray s = new JSONArray(http.get("https://www.pegelonline.wsv.de/webservices/rest-api/v2/stations.json?includeTimeseries=true&includeCurrentMeasurement=true&ids=" + ids));
            for (int i = 0; i < s.length(); i++) wsv.put(s.getJSONObject(i).getString("uuid"), s.getJSONObject(i));
        }
        for (int i = 0; i < favs.length(); i++) {
            JSONObject f = favs.getJSONObject(i);
            String id = f.getString("id"), name = f.optString("name");
            JSONObject l = land.get(id), w = wsv.get(id);
            String tail = "keine Daten"; boolean warn = false;
            if (l != null && !l.isNull("v")) {
                double v = l.getDouble("v");
                boolean old = now - l.optLong("ts") > 6 * 3600000L;
                tail = Math.round(v) + " cm" + (old ? " (alt)" : arrow(l.optDouble("d", 0)));
                JSONArray inf = l.optJSONArray("inf");
                if (!old && inf != null && inf.length() > 0 && v >= inf.getDouble(0)) warn = true;
            } else if (w != null) {
                JSONArray t = w.getJSONArray("timeseries");
                for (int k = 0; k < t.length(); k++) {
                    JSONObject c = t.getJSONObject(k).optJSONObject("currentMeasurement");
                    if (!t.getJSONObject(k).optString("shortname").equals("W") || c == null) continue;
                    boolean old = now - OffsetDateTime.parse(c.getString("timestamp")).toInstant().toEpochMilli() > 6 * 3600000L;
                    tail = Math.round(c.getDouble("value")) + " " + t.getJSONObject(k).optString("unit", "cm") + (old ? " (alt)" : "");
                    warn = !old && c.optString("stateMnwMhw").equals("high");
                }
            }
            out.put(new JSONObject().put("name", name).put("val", tail).put("warn", warn));
        }
        return out;
    }
    private static String arrow(double d) { return d >= 3 ? " ↑" : d <= -3 ? " ↓" : " →"; }
}
