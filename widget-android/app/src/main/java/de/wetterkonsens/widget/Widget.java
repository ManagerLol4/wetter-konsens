package de.wetterkonsens.widget;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.widget.RemoteViews;
import org.json.JSONArray;
import org.json.JSONObject;

public class Widget extends AppWidgetProvider {
    private static final int[] ROWS = { R.id.g0, R.id.g1, R.id.g2 };

    @Override public void onUpdate(Context c, AppWidgetManager m, int[] ids) { draw(c); LoadJob.now(c); }
    @Override public void onAppWidgetOptionsChanged(Context c, AppWidgetManager m, int id, Bundle o) { draw(c); }

    static void draw(Context c) {
        AppWidgetManager m = AppWidgetManager.getInstance(c);
        for (int id : m.getAppWidgetIds(new ComponentName(c, Widget.class)))
            m.updateAppWidget(id, views(c, m.getAppWidgetOptions(id).getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0)));
    }

    static RemoteViews views(Context c, int height) {
        RemoteViews v = new RemoteViews(c.getPackageName(), R.layout.widget);
        JSONObject cfg = Store.get(c, "cfg"), s = Store.get(c, "state");
        boolean ready = cfg.has("lat");
        long now = System.currentTimeMillis();
        JSONObject t = s.optJSONObject("temp");
        boolean ok = t != null && now - t.optLong("ts") < 3 * 3600000L;
        v.setTextViewText(R.id.temp, ok ? Data.deg(t.optDouble("t")) : "–°");
        v.setTextViewText(R.id.place, ready ? ok ? t.optString("name") : cfg.optString("name") : "Noch nicht eingerichtet");
        // Regen-Aussagen gelten nur kurz
        String rain = ready && now - s.optLong("rainAt") < 45 * 60000L ? s.optString("rain") : "";
        // nur eine Zeile hoch: der Regen-Satz ersetzt die Uhrzeit
        boolean flat = height > 0 && height < 90;
        String when = !ready ? "Hier tippen" : !ok ? "kein aktueller Messwert"
            : (t.optString("name").endsWith("(Vorhersage)") ? "Stand " : "gemessen um ") + Data.clock(t.optLong("ts")) + " Uhr";
        v.setTextViewText(R.id.when, flat && !rain.isEmpty() ? rain : when);
        v.setTextViewText(R.id.rain, rain);
        v.setViewVisibility(R.id.rain, flat || rain.isEmpty() ? View.GONE : View.VISIBLE);
        JSONArray g = s.optJSONArray("gauges");
        int room = height == 0 ? 3 : Math.max(0, (height - 84) / 19);
        for (int i = 0; i < ROWS.length; i++) {
            JSONObject r = ready && g != null && i < room ? g.optJSONObject(i) : null;
            v.setViewVisibility(ROWS[i], r == null ? View.GONE : View.VISIBLE);
            if (r == null) continue;
            boolean old = now - s.optLong("gaugesAt") > 6 * 3600000L;
            v.setTextViewText(ROWS[i], (r.optBoolean("warn") ? "⚠ " : "") + r.optString("text") + (old ? " (alt)" : ""));
            v.setTextColor(ROWS[i], r.optBoolean("warn") ? 0xFFFF6B6B : 0xFFA3ABB6);
        }
        Intent open = ready ? new Intent(Intent.ACTION_VIEW, Uri.parse(Data.APP)) : new Intent(c, SetupActivity.class);
        v.setOnClickPendingIntent(R.id.root, PendingIntent.getActivity(c, ready ? 1 : 2, open.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT));
        return v;
    }
}
