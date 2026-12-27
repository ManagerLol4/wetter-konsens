package de.wetterkonsens.widget;

import android.app.Activity;
import android.app.AlertDialog;
import android.appwidget.AppWidgetManager;
import android.content.ComponentName;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.nio.charset.StandardCharsets;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Kleine Einrichtungsseite: übernimmt Ort, Station und Pegel aus der Wetter-App. */
public class SetupActivity extends Activity {
    private TextView info;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        LinearLayout l = new LinearLayout(this);
        l.setOrientation(LinearLayout.VERTICAL);
        int p = (int) (24 * getResources().getDisplayMetrics().density);
        l.setPadding(p, 2 * p, p, p);
        text(l, "Wetter-Konsens Widget", 24);
        info = text(l, "", 16);
        button(l, "Widget auf den Startbildschirm legen", () -> {
            AppWidgetManager m = getSystemService(AppWidgetManager.class);
            if (m.isRequestPinAppWidgetSupported()) m.requestPinAppWidget(new ComponentName(this, Widget.class), null, null);
        });
        button(l, "Jetzt aktualisieren", () -> refresh("Aktualisiert."));
        button(l, "Wetter-App öffnen", () -> startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(Data.APP + "?view=settings"))));
        setContentView(l);
        show("");
        if (b == null) take(getIntent());
    }
    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); take(i); }

    private TextView text(LinearLayout l, String s, int size) {
        TextView t = new TextView(this);
        t.setText(s); t.setTextSize(size); t.setTextColor(getColor(R.color.ink)); t.setPadding(0, 0, 0, 40);
        l.addView(t);
        return t;
    }
    private void button(LinearLayout l, String s, Runnable r) {
        Button b = new Button(this);
        b.setText(s); b.setAllCaps(false); b.setOnClickListener(v -> r.run());
        l.addView(b);
    }

    /** Link aus der Wetter-App. Da ihn jede Seite aufrufen könnte, wird vor dem Übernehmen gefragt. */
    private void take(Intent i) {
        Uri u = i == null ? null : i.getData();
        if (u == null || !"wetterkonsens".equals(u.getScheme())) return;
        try {
            JSONObject c = new JSONObject(new String(Base64.decode(u.getQueryParameter("c"), Base64.URL_SAFE), StandardCharsets.UTF_8));
            c.getDouble("lat"); c.getDouble("lon");
            new AlertDialog.Builder(this).setTitle("Einstellungen übernehmen?").setMessage(describe(c))
                .setPositiveButton("Übernehmen", (d, w) -> {
                    Store.put(this, "cfg", c);
                    Store.put(this, "state", new JSONObject());
                    refresh("Übernommen.");
                }).setNegativeButton("Abbrechen", null).show();
        } catch (JSONException | RuntimeException e) {
            show("Der Link aus der Wetter-App war unvollständig. Bitte dort noch einmal tippen.");
        }
    }
    private String describe(JSONObject c) {
        String sel = c.optString("sel");
        JSONObject p = c.optJSONObject("pws");
        String st = sel.equals("pws") && p != null ? (p.optString("name").isEmpty() ? p.optString("id") : p.optString("name")) : sel.startsWith("sc:") ? "private Station " + c.optString("topName") : "nächste DWD-Station";
        StringBuilder s = new StringBuilder("Ort: " + c.optString("name") + "\nStation: " + st + "\nPegel: ");
        JSONArray f = c.optJSONArray("favs");
        if (f == null || f.length() == 0) return s + "keine (in der App unter Umwelt mit dem Stern merken)";
        for (int i = 0; i < f.length(); i++) s.append(i > 0 ? ", " : "").append(f.optJSONObject(i).optString("name"));
        return s.toString();
    }
    private void show(String first) {
        JSONObject c = Store.get(this, "cfg");
        info.setText((first.isEmpty() ? "" : first + "\n\n") + (c.has("lat") ? describe(c)
            : "Noch nicht eingerichtet. Öffne die Wetter-App: Einstellungen → Widget → „Ans Widget übergeben“."));
    }
    private void refresh(String done) {
        show("Lade …");
        new Thread(() -> {
            LoadJob.load(this);
            Widget.draw(this);
            runOnUiThread(() -> {
                JSONObject t = Store.get(this, "state").optJSONObject("temp");
                show(done + (t == null ? " Gerade kommt kein Messwert." : " Messwert: " + Data.deg(t.optDouble("t")) + " (" + t.optString("name") + ")"));
            });
        }).start();
    }
}
