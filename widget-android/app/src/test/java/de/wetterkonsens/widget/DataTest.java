package de.wetterkonsens.widget;

import static org.junit.Assert.*;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import org.json.JSONArray;
import org.json.JSONObject;
import org.junit.Test;

public class DataTest {
    static final long NOW = 1798399800000L; // 27.12.2026 20:30
    static List<double[]> v(double... mm) { List<double[]> l = new ArrayList<>(); for (int i = 0; i < 25; i++) l.add(new double[] { NOW + i * 300000L, i < mm.length ? mm[i] : 0 }); return l; }

    @Test public void rainSentences() {
        assertEquals("Trocken bis mind. 22:30 Uhr", Data.rainText(v(), NOW));
        assertEquals("Regen 20:50 bis 21:10 Uhr", Data.rainText(v(0, 0, 0, 0, .1, .1, .1, .1), NOW));
        assertEquals("Regen bis 20:45 Uhr", Data.rainText(v(.1, .1, .1), NOW));
        double[] all = new double[25]; java.util.Arrays.fill(all, .1);
        assertEquals("Regen, hält länger an", Data.rainText(v(all), NOW));
        assertEquals("", Data.rainText(new ArrayList<>(), NOW));
    }
    @Test public void degrees() { assertEquals("−2,3°", Data.deg(-2.34)); assertEquals("0,0°", Data.deg(-0.04)); }

    @Test public void stationAndFallback() throws Exception {
        JSONObject cfg = new JSONObject("{lat:51,lon:7,name:'Ort',sel:'pws',pws:{id:'ITEST1',key:'k',name:'Teststation'}}");
        String pws = "{\"observations\":[{\"epoch\":" + (NOW / 1000 - 300) + ",\"neighborhood\":\"X\",\"metric\":{\"temp\":4.3}}]}";
        String dwd = "{\"weather\":{\"source_id\":1,\"temperature\":6.6,\"timestamp\":\"2026-12-27T19:00:00+00:00\"},\"sources\":[{\"id\":1,\"station_name\":\"Ort\"}]}";
        JSONObject a = Data.temp(cfg, u -> u.contains("api.weather.com") ? pws : dwd, NOW);
        assertEquals("Teststation", a.getString("name")); assertEquals(4.3, a.getDouble("t"), 0);
        JSONObject b = Data.temp(cfg, u -> { if (u.contains("api.weather.com")) throw new IOException("401"); return dwd; }, NOW);
        assertEquals("DWD Ort", b.getString("name"));
        assertNull(Data.temp(cfg, u -> { throw new IOException("offline"); }, NOW));
    }
    @Test public void gauges() throws Exception {
        String j = "{\"s\":[{\"id\":\"wv-A\",\"v\":35,\"d\":-4,\"ts\":" + NOW + ",\"inf\":[130,170]},{\"id\":\"wv-B\",\"v\":140,\"d\":20,\"ts\":" + NOW + ",\"inf\":[130,170]},{\"id\":\"wv-C\",\"v\":10,\"d\":0,\"ts\":1}]}";
        JSONArray f = new JSONArray("[{id:'land-wv-A',name:'A'},{id:'land-wv-B',name:'B'},{id:'land-wv-C',name:'C'},{id:'land-wv-D',name:'D'}]"), r = Data.gauges(f, u -> j, NOW);
        assertEquals("35 cm ↓", r.getJSONObject(0).getString("val")); assertFalse(r.getJSONObject(0).getBoolean("warn"));
        assertEquals("140 cm ↑", r.getJSONObject(1).getString("val")); assertTrue(r.getJSONObject(1).getBoolean("warn"));
        assertEquals("10 cm (alt)", r.getJSONObject(2).getString("val")); assertEquals("keine Daten", r.getJSONObject(3).getString("val"));
    }
    @Test public void icons() {
        assertEquals("sun", Data.icon(java.util.Arrays.asList(0, 0, 1, 0), true)); assertEquals("moon", Data.icon(java.util.Arrays.asList(0, 0), false));
        assertEquals("partly", Data.icon(java.util.Arrays.asList(2, 1, 3, 2), true)); assertEquals("cloud", Data.icon(java.util.Arrays.asList(3, 3, 61, 3), true));
        assertEquals("rain", Data.icon(java.util.Arrays.asList(61, 80, 3, 3), true)); assertEquals("snow", Data.icon(java.util.Arrays.asList(71, 73, 61, 3), true));
        assertEquals("thunder", Data.icon(java.util.Arrays.asList(95, 95, 61, 3), true)); assertEquals("cloud", Data.icon(new ArrayList<>(), true));
    }
    /** Echte Dienste, damit Formatänderungen auffallen. */
    @Test public void live() throws Exception {
        JSONObject cfg = new JSONObject("{lat:50.94,lon:6.96,name:'Köln',sel:'dwd'}");
        long now = System.currentTimeMillis();
        JSONObject t = Data.temp(cfg, Data::http, now);
        JSONObject rain = Data.rain(cfg, Data::http, now), fc = Data.hours(cfg, Data::http, now);
        JSONArray g = Data.gauges(new JSONArray("[{id:'land-wv-SLUH',name:'Eschbach'},{id:'a6ee8177-107b-47dd-bcfd-30960ccc6e9c',name:'Rhein Köln'}]"), Data::http, now);
        System.out.println("LIVE " + t + " | " + rain + " | " + fc + " | " + g);
        assertNotNull(t); assertFalse(rain.getString("text").isEmpty()); assertTrue(fc.getJSONArray("h").length() > 20); assertTrue(fc.has("hi")); assertFalse(g.toString().contains("keine Daten"));
    }
}
