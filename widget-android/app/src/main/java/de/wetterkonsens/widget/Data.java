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

    /** Regen in den nächsten 2 Stunden nach DWD-Radar, gleiche Regeln wie nowcast() in docs/core.js; "" = keine Aussage (außerhalb Deutschlands). */
    static String rain(JSONObject cfg, Http http, long now) throws IOException, JSONException {
        JSONObject j = new JSONObject(http.get("https://api.brightsky.dev/radar?distance=2000&format=plain&lat=" + cfg.getDouble("lat") + "&lon=" + cfg.getDouble("lon")
            + "&date=" + Instant.ofEpochMilli(now - 300000).toString().substring(0, 19) + "Z"));
        JSONObject at = j.optJSONObject("latlon_position");
        if (at == null) return "";
        int x = (int) Math.round(at.optDouble("x", -9)), y = (int) Math.round(at.optDouble("y", -9));
        if (x < 0 || y < 0) return "";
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
        return rainText(v, now);
    }
    static String rainText(List<double[]> v, long now) {
        if (v.size() < 6) return "";
        int b = -1, last = v.size() - 1;
        for (int i = 0; i <= last && b < 0; i++) if (wet(v, i) && (i == last || wet(v, i + 1))) b = i;
        if (b < 0) return "Trocken bis mindestens " + clock((long) v.get(last)[0]) + " Uhr";
        int e = b;
        for (int i = b; i <= last && i - e <= 3; i++) if (wet(v, i)) e = i;
        boolean open = e >= last - 2;
        String from = clock((long) v.get(b)[0]), to = clock((long) v.get(e)[0] + 300000);
        if (b == 0) return open ? "Regen, hält länger an" : "Regen bis etwa " + to + " Uhr";
        return "Regen ab etwa " + from + (open ? " Uhr" : " bis " + to + " Uhr");
    }
    private static boolean wet(List<double[]> v, int i) { return i < v.size() && v.get(i)[1] >= 0.02; }

    /** Zeilen für die gemerkten Pegel: { text, warn }. */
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
            out.put(new JSONObject().put("text", name + "  " + tail).put("warn", warn));
        }
        return out;
    }
    private static String arrow(double d) { return d >= 3 ? " ↑" : d <= -3 ? " ↓" : " →"; }
}
