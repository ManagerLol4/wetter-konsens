package de.wetterkonsens.widget;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Holt die Werte im Hintergrund. Was gerade nicht erreichbar ist, behält den letzten Stand. */
public class LoadJob extends JobService {
    static void now(Context c) {
        c.getSystemService(JobScheduler.class).schedule(new JobInfo.Builder(1, new ComponentName(c, LoadJob.class))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).build());
    }

    @Override public boolean onStartJob(JobParameters p) {
        new Thread(() -> {
            try { load(this); } catch (RuntimeException e) { android.util.Log.w("WK-Widget", "Abruf", e); }
            Widget.draw(this);
            jobFinished(p, false);
        }).start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters p) { return true; }

    static synchronized void load(Context c) {
        JSONObject cfg = Store.get(c, "cfg"), s = Store.get(c, "state");
        if (!cfg.has("lat")) return;
        long now = System.currentTimeMillis();
        try {
            JSONObject t = Data.temp(cfg, Data::http, now);
            if (t != null) s.put("temp", t);
            try { s.put("rain", Data.rain(cfg, Data::http, now)).put("rainAt", now); } catch (java.io.IOException | JSONException e) { /* alter Stand */ }
            try { s.put("fc", Data.hours(cfg, Data::http, now)).put("fcAt", now); } catch (java.io.IOException | JSONException e) { /* alter Stand */ }
            JSONArray f = cfg.optJSONArray("favs");
            if (f == null || f.length() == 0) s.remove("gauges");
            else try { s.put("gauges", Data.gauges(f, Data::http, now)).put("gaugesAt", now); } catch (java.io.IOException | JSONException e) { /* alter Stand */ }
        } catch (JSONException e) { return; }
        Store.put(c, "state", s);
    }
}
