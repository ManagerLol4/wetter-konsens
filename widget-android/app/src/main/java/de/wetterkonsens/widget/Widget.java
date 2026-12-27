package de.wetterkonsens.widget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

public class Widget extends AppWidgetProvider {
    @Override public void onUpdate(Context c, AppWidgetManager m, int[] ids) { draw(c); LoadJob.now(c); }
    @Override public void onAppWidgetOptionsChanged(Context c, AppWidgetManager m, int id, Bundle o) { draw(c); }

    static void draw(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        JSONObject cfg = Store.get(c, "cfg"), s = Store.get(c, "state");
        for (int id : m.getAppWidgetIds(new ComponentName(c, Widget.class))) {
            int height = m.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0);
            // bei größer eingestellter Schrift passt weniger hinein
            height = Math.round(height / Math.max(1f, c.getResources().getConfiguration().fontScale));
            RemoteViews v = views(c, cfg, s, height, System.currentTimeMillis());
            boolean ready = cfg.has("lat");
            Intent open = ready ? new Intent(Intent.ACTION_VIEW, Uri.parse(Data.APP)) : new Intent(c, SetupActivity.class);
            v.setOnClickPendingIntent(R.id.root, PendingIntent.getActivity(c, ready ? 1 : 2, open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
            m.updateAppWidget(id, v);
        }
    }

    /** height in dp, 0 = unbekannt. Was nicht hineinpasst, entfällt: zuerst die Stunden, dann die Pegel, dann die Regenzeile. */
    static RemoteViews views(Context c, JSONObject cfg, JSONObject s, int height, long now) {
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget);
        boolean ready = cfg.has("lat");
        JSONObject t = s.optJSONObject("temp"), fc = now - s.optLong("fcAt") < 8 * 3600000L ? s.optJSONObject("fc") : null;
        // Regen-Aussagen gelten nur kurz
        JSONObject rain = ready && now - s.optLong("rainAt") < 45 * 60000L ? s.optJSONObject("rain") : null;
        boolean ok = t != null && now - t.optLong("ts") < 3 * 3600000L;
        JSONArray h = fc == null ? null : fc.optJSONArray("h");
        int first = 0;
        while (h != null && first < h.length() && h.optJSONArray(first).optLong(0) <= now - 3600000L) first++;
        boolean hasHours = h != null && first < h.length();

        String icon = hasHours ? h.optJSONArray(first).optString(2) : "cloud";
        int hour = (int) Math.floorMod((now / 1000 + (fc == null ? 3600 : fc.optInt("off"))) / 3600, 24L);
        boolean day = hour >= 7 && hour < 19;
        if (icon.equals("moon") || icon.equals("partlynight")) day = false; else if (icon.equals("sun") || icon.equals("partly")) day = true;
        // das Radar weiß es für jetzt besser als die Modelle
        if (rain != null) {
            boolean wet = rain.optBoolean("wet"), says = icon.equals("rain") || icon.equals("snow") || icon.equals("thunder");
            if (wet && !says) icon = ok && t.optDouble("t") <= 0.5 ? "snow" : "rain";
            if (!wet && says) icon = "cloud";
        }
        v.setInt(R.id.root, "setBackgroundResource", res(c, "bg_" + (ready ? Data.theme(icon, day) : "nightcloud")));
        v.setImageViewResource(R.id.icon, res(c, "ic_" + (ready ? icon : "partly")));

        v.setTextViewText(R.id.temp, ok ? Data.deg(t.optDouble("t")) : "–°");
        v.setTextViewText(R.id.place, ready ? ok ? t.optString("name") : cfg.optString("name") : "Noch nicht eingerichtet");
        JSONArray g = ready ? s.optJSONArray("gauges") : null;
        boolean hasGauges = g != null && g.length() > 0;
        // wenig Platz: der Regen-Satz steht oben neben der Temperatur statt in einer eigenen Zeile
        boolean flat = height > 0 && (height < 95 || hasGauges && height >= 146 && height < 176);
        String when = !ready ? "Hier tippen" : !ok ? "kein aktueller Messwert"
            : Data.clock(t.optLong("ts")) + " Uhr"
                + (fc != null && fc.has("hi") ? "   ↓" + whole(fc.optDouble("lo")) + " ↑" + whole(fc.optDouble("hi")) : "");
        String soon = rain == null ? "" : icon.equals("snow") ? rain.optString("text").replace("Regen", "Schnee") : rain.optString("text");
        v.setTextViewText(R.id.when, flat && rain != null ? soon : when);

        int left = (height == 0 ? 220 : height) - 78;
        boolean showRain = !flat && rain != null;
        if (showRain) left -= 24;
        boolean showGauges = hasGauges && left >= 68;
        if (showGauges) left -= 74;
        boolean showHours = ready && hasHours && left >= 62;

        v.setViewVisibility(R.id.rainrow, showRain ? View.VISIBLE : View.GONE);
        if (showRain) {
            v.setTextViewText(R.id.rain, soon);
            Bitmap b = bars(rain.optJSONArray("bars"));
            v.setViewVisibility(R.id.bars, b == null ? View.GONE : View.VISIBLE);
            if (b != null) v.setImageViewBitmap(R.id.bars, b);
        }
        v.setViewVisibility(R.id.hours, showHours ? View.VISIBLE : View.GONE);
        v.removeAllViews(R.id.hours);
        if (showHours) for (int i = first + 1, n = 0; i < h.length() && n < 6; i += 2, n++) {
            JSONArray x = h.optJSONArray(i);
            RemoteViews r = new RemoteViews(c.getPackageName(), R.layout.hour);
            r.setTextViewText(R.id.h, String.format(Locale.GERMANY, "%02d Uhr", Math.floorMod((x.optLong(0) / 1000 + fc.optInt("off")) / 3600, 24L)));
            r.setImageViewResource(R.id.hi, res(c, "ic_" + x.optString(2)));
            r.setTextViewText(R.id.ht, whole(x.optDouble(1)));
            v.addView(R.id.hours, r);
        }
        v.setViewVisibility(R.id.gauges, showGauges ? View.VISIBLE : View.GONE);
        v.removeAllViews(R.id.gauges);
        boolean old = now - s.optLong("gaugesAt") > 6 * 3600000L;
        if (showGauges) for (int i = 0; i < Math.min(3, g.length()); i++) {
            JSONObject x = g.optJSONObject(i);
            RemoteViews r = new RemoteViews(c.getPackageName(), R.layout.gauge);
            // Gewässer und Ort untereinander
            r.setTextViewText(R.id.gn, x.optString("name").replaceFirst(" ", "\n"));
            r.setTextViewText(R.id.gv, (x.optBoolean("warn") ? "⚠ " : "") + x.optString("val") + (old ? " (alt)" : ""));
            r.setInt(R.id.chip, "setBackgroundResource", x.optBoolean("warn") ? R.drawable.chip_warn : R.drawable.chip);
            v.addView(R.id.gauges, r);
        }
        return v;
    }
    private static String whole(double t) { long r = Math.round(t); return (r < 0 ? "−" + -r : "" + r) + "°"; }
    private static int res(Context c, String name) {
        switch (name) {
            case "bg_clear": return R.drawable.bg_clear;
            case "bg_cloud": return R.drawable.bg_cloud;
            case "bg_rain": return R.drawable.bg_rain;
            case "bg_snow": return R.drawable.bg_snow;
            case "bg_thunder": return R.drawable.bg_thunder;
            case "bg_night": return R.drawable.bg_night;
            case "bg_nightcloud": return R.drawable.bg_nightcloud;
            case "ic_sun": return R.drawable.ic_sun;
            case "ic_moon": return R.drawable.ic_moon;
            case "ic_partly": return R.drawable.ic_partly;
            case "ic_partlynight": return R.drawable.ic_partlynight;
            case "ic_rain": return R.drawable.ic_rain;
            case "ic_snow": return R.drawable.ic_snow;
            case "ic_thunder": return R.drawable.ic_thunder;
            case "ic_fog": return R.drawable.ic_fog;
            default: return R.drawable.ic_cloud;
        }
    }
    /** Radar der nächsten 2 Stunden als kleine Balken; null, wenn es trocken bleibt. */
    private static Bitmap bars(JSONArray a) {
        if (a == null || a.length() == 0) return null;
        double max = 0;
        for (int i = 0; i < a.length(); i++) max = Math.max(max, a.optDouble(i, 0));
        if (max < 0.02) return null;
        int w = 336, h = 72, n = a.length();
        Bitmap b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas k = new Canvas(b);
        Paint p = new Paint(Paint.ANTI_ALIAS_FLAG);
        float step = (float) w / n;
        for (int i = 0; i < n; i++) {
            double mm = a.optDouble(i, 0);
            p.setColor(mm >= 0.02 ? 0xFF7CC4FF : 0x40FFFFFF);
            // Wurzel, damit auch leichter Regen neben einem Schauer sichtbar bleibt
            float y = mm >= 0.02 ? (float) (h * (0.22 + 0.78 * Math.sqrt(mm / Math.max(max, 0.25)))) : 7;
            k.drawRoundRect(i * step + 2, h - y, (i + 1) * step - 2, h, 4, 4, p);
        }
        return b;
    }
}
