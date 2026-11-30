package com.prestamos.app;

import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Base de datos SQLite local del teléfono.
 * El esquema de tablas lo crea la capa de la aplicación (app.js) con
 * "CREATE TABLE IF NOT EXISTS", así se mantiene en un solo lugar.
 */
public class DbHelper extends SQLiteOpenHelper {

    private static final String DB_NAME = "prestamos.db";
    private static final int DB_VERSION = 1;

    public DbHelper(Context ctx) {
        super(ctx, DB_NAME, null, DB_VERSION);
    }

    @Override
    public void onCreate(SQLiteDatabase db) { }

    @Override
    public void onUpgrade(SQLiteDatabase db, int oldV, int newV) { }

    private static Object[] toArgs(JSONArray params) throws Exception {
        if (params == null) return new Object[0];
        Object[] out = new Object[params.length()];
        for (int i = 0; i < params.length(); i++) {
            Object v = params.get(i);
            if (v == JSONObject.NULL) out[i] = null;
            else if (v instanceof Integer) out[i] = ((Integer) v).longValue();
            else if (v instanceof Long || v instanceof Double) out[i] = v;
            else if (v instanceof Boolean) out[i] = ((Boolean) v) ? 1L : 0L;
            else out[i] = String.valueOf(v);
        }
        return out;
    }

    private static String[] toStringArgs(JSONArray params) throws Exception {
        if (params == null) return new String[0];
        String[] out = new String[params.length()];
        for (int i = 0; i < params.length(); i++) {
            Object v = params.get(i);
            out[i] = (v == JSONObject.NULL) ? null : String.valueOf(v);
        }
        return out;
    }

    public synchronized String query(String sql, String paramsJson) {
        Cursor c = null;
        try {
            JSONArray params = (paramsJson == null || paramsJson.isEmpty()) ? null : new JSONArray(paramsJson);
            c = getReadableDatabase().rawQuery(sql, toStringArgs(params));
            JSONArray rows = new JSONArray();
            int cols = c.getColumnCount();
            while (c.moveToNext()) {
                JSONObject row = new JSONObject();
                for (int i = 0; i < cols; i++) {
                    String name = c.getColumnName(i);
                    switch (c.getType(i)) {
                        case Cursor.FIELD_TYPE_NULL: row.put(name, JSONObject.NULL); break;
                        case Cursor.FIELD_TYPE_INTEGER: row.put(name, c.getLong(i)); break;
                        case Cursor.FIELD_TYPE_FLOAT: row.put(name, c.getDouble(i)); break;
                        default: row.put(name, c.getString(i));
                    }
                }
                rows.put(row);
            }
            return rows.toString();
        } catch (Exception e) {
            return errorJson(e);
        } finally {
            if (c != null) c.close();
        }
    }

    public synchronized String exec(String sql, String paramsJson) {
        try {
            JSONArray params = (paramsJson == null || paramsJson.isEmpty()) ? null : new JSONArray(paramsJson);
            getWritableDatabase().execSQL(sql, toArgs(params));
            return "{\"ok\":true}";
        } catch (Exception e) {
            return errorJson(e);
        }
    }

    /** Ejecuta varias sentencias en una sola transacción: [{"sql":"...","params":[...]}] */
    public synchronized String batch(String json) {
        SQLiteDatabase db = getWritableDatabase();
        db.beginTransaction();
        try {
            JSONArray list = new JSONArray(json);
            for (int i = 0; i < list.length(); i++) {
                JSONObject o = list.getJSONObject(i);
                db.execSQL(o.getString("sql"), toArgs(o.optJSONArray("params")));
            }
            db.setTransactionSuccessful();
            return "{\"ok\":true}";
        } catch (Exception e) {
            return errorJson(e);
        } finally {
            db.endTransaction();
        }
    }

    private static String errorJson(Exception e) {
        try {
            JSONObject o = new JSONObject();
            o.put("error", String.valueOf(e.getMessage()));
            return o.toString();
        } catch (Exception ignored) {
            return "{\"error\":\"error\"}";
        }
    }
}
