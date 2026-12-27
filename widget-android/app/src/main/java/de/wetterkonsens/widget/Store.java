package de.wetterkonsens.widget;

import android.content.Context;
import org.json.JSONException;
import org.json.JSONObject;

/** Einstellungen und letzter Stand, nur auf diesem Gerät. */
final class Store {
    static JSONObject get(Context c, String key) {
        try { return new JSONObject(c.getSharedPreferences("widget", 0).getString(key, "{}")); } catch (JSONException e) { return new JSONObject(); }
    }
    static void put(Context c, String key, JSONObject v) { c.getSharedPreferences("widget", 0).edit().putString(key, v.toString()).apply(); }
}
