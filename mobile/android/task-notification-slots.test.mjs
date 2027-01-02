import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

// Exercise the production notification controller against simple in-memory
// Android service stand-ins, without creating real notifications or pairings.
test("Android reuses an empty notification slot before replacing an unread alert", t => {
  const source = readFileSync(new URL("src/io/github/leexeo/cage/mobile/TaskNotifications.java", import.meta.url), "utf8")
    .replace(/^package .*|^import android\..*/gm, "");
  const dir = mkdtempSync(join(tmpdir(), "task-alert-slots-"));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  writeFileSync(join(dir, "Probe.java"), `${source}
class Probe {
    static void check(boolean condition, String message) { if (!condition) throw new AssertionError(message); }
    public static void main(String[] args) {
        Context context = new Context();
        TaskNotifications alerts = new TaskNotifications(context);
        alerts.setEnabled(true);
        String host = "fixture-relay\\nfixture-pin";
        for (int i = 0; i < 16; i++) alerts.post(host, TaskNotifications.COMPLETION, "session-" + i, "completed");
        check(context.notifications.visible.size() == 16, "the controller must post all sixteen initial alerts");
        Intent originalTap = context.notifications.visible.get(6201).tap.intent;
        for (int i = 1; i < 16; i++) alerts.clearSession(host, "session-" + i);
        check(context.notifications.visible.size() == 1, "only the original unread alert should remain");
        alerts.post(host, TaskNotifications.COMPLETION, "new-session", "completed");
        check(context.notifications.visible.size() == 2, "new task replaced an unrelated unread alert despite fifteen free slots");
        check(alerts.consume(originalTap) != null, "the retained alert must still open its original session");
        check(context.notifications.visible.size() == 1, "consuming old alert must leave the new alert");
        alerts.post(host, TaskNotifications.APPROVAL, "new-session", "");
        check(context.notifications.visible.size() == 1, "same-session update must reuse its current slot");
        alerts.clearSession(host, "new-session");
        check(context.notifications.visible.isEmpty(), "clearing notification should release its slot");
        for (int i = 0; i < 17; i++) alerts.post(host, TaskNotifications.COMPLETION, "capacity-" + i, "completed");
        check(context.notifications.visible.size() == 16, "fully occupied slots must still enforce bounded storage");

        // Full ring with next=0: refilling released slot 5 must not move the eviction position to 6.
        Context ring = new Context();
        TaskNotifications ringAlerts = new TaskNotifications(ring);
        ringAlerts.setEnabled(true);
        for (int i = 0; i < 16; i++) ringAlerts.post(host, TaskNotifications.COMPLETION, "ring-" + i, "completed");
        Intent slot0 = ring.notifications.visible.get(6201).tap.intent;
        Intent slot1 = ring.notifications.visible.get(6202).tap.intent;
        Intent slot6 = ring.notifications.visible.get(6207).tap.intent;
        ringAlerts.clearSession(host, "ring-5");
        check(!ring.notifications.visible.containsKey(6206), "clearing ring-5 must release slot 5");
        ringAlerts.post(host, TaskNotifications.COMPLETION, "ring-refill", "completed");
        check(ring.notifications.visible.containsKey(6206), "the new alert must reuse released slot 5");
        Intent slot5 = ring.notifications.visible.get(6206).tap.intent;
        check(ring.notifications.visible.get(6201).tap.intent == slot0, "reusing slot 5 must not replace slot 0");
        ringAlerts.post(host, TaskNotifications.COMPLETION, "ring-overflow-0", "completed");
        check(ring.notifications.visible.get(6207).tap.intent == slot6, "reusing slot 5 must not move eviction to slot 6");
        check(ring.notifications.visible.get(6201).tap.intent != slot0, "the next full allocation must still evict slot 0");
        check(ring.notifications.visible.get(6202).tap.intent == slot1, "the first eviction must leave slot 1 alone");
        ringAlerts.post(host, TaskNotifications.COMPLETION, "ring-overflow-1", "completed");
        check(ring.notifications.visible.get(6202).tap.intent != slot1, "a real eviction must advance the ring to slot 1");
        check(ring.notifications.visible.get(6206).tap.intent == slot5, "the refilled alert must remain");
        check(ring.notifications.visible.size() == 16, "the ring must stay bounded");
    }
}
class R {
    static class string {
        static final int notif_channel_status=1, notif_channel_completed=2, notif_channel_approval=3,
            notif_approval_title=4, notif_turn_failed_title=5, notif_turn_completed_title=6, notif_open_session=7;
    }
    static class drawable { static final int cage_notification=0; }
}
class MainActivity {}
class Context {
    static final int MODE_PRIVATE=0;
    final NotificationManager notifications = new NotificationManager();
    final java.util.Map<String,SharedPreferences> prefs = new java.util.HashMap<>();
    Context getApplicationContext() { return this; }
    NotificationManager getSystemService(Class<NotificationManager> type) { return notifications; }
    SharedPreferences getSharedPreferences(String name, int mode) { return prefs.computeIfAbsent(name,k->new SharedPreferences()); }
    String getString(int id) { return String.valueOf(id); }
}
class SharedPreferences {
    final java.util.Map<String,Object> values = new java.util.HashMap<>();
    boolean getBoolean(String key, boolean fallback) { return (Boolean)values.getOrDefault(key,fallback); }
    String getString(String key, String fallback) { return (String)values.getOrDefault(key,fallback); }
    int getInt(String key, int fallback) { return (Integer)values.getOrDefault(key,fallback); }
    Editor edit() { return new Editor(); }
    class Editor {
        Editor putBoolean(String k, boolean v) { values.put(k,v); return this; }
        Editor putInt(String k, int v) { values.put(k,v); return this; }
        Editor putString(String k, String v) { values.put(k,v); return this; }
        Editor remove(String k) { values.remove(k); return this; }
        void apply() {}
    }
}
class NotificationManager {
    static final int IMPORTANCE_LOW=2,IMPORTANCE_DEFAULT=3,IMPORTANCE_HIGH=4,IMPORTANCE_NONE=0;
    final java.util.Map<Integer,Notification> visible = new java.util.HashMap<>();
    final java.util.Map<String,NotificationChannel> channels = new java.util.HashMap<>();
    void createNotificationChannel(NotificationChannel channel) { channels.put(channel.id,channel); }
    NotificationChannel getNotificationChannel(String kind) { return channels.get(kind); }
    boolean areNotificationsEnabled() { return true; }
    void notify(int id, Notification alert) { visible.put(id,alert); }
    void cancel(int id) { visible.remove(id); }
}
class NotificationChannel {
    final String id; final int importance;
    NotificationChannel(String id, String name, int importance) { this.id=id;this.importance=importance; }
    void setShowBadge(boolean show) {} void setSound(Object a,Object b) {} int getImportance() { return importance; }
}
class Intent {
    static final int FLAG_ACTIVITY_SINGLE_TOP=1,FLAG_ACTIVITY_CLEAR_TOP=2;
    final java.util.Map<String,String> extras = new java.util.HashMap<>();
    Intent(Context context, Class<?> activity) {}
    Intent addFlags(int flags) { return this; }
    Intent putExtra(String key,String value) { extras.put(key,value);return this; }
    String getStringExtra(String key) { return extras.get(key); }
    void removeExtra(String key) { extras.remove(key); }
}
class PendingIntent {
    static final int FLAG_CANCEL_CURRENT=1,FLAG_ONE_SHOT=2,FLAG_IMMUTABLE=4;
    final Intent intent;
    PendingIntent(Intent i) { intent=i; }
    static PendingIntent getActivity(Context context,int code,Intent i,int flags) { return new PendingIntent(i); }
}
class Notification {
    static final String CATEGORY_STATUS="status"; static final int VISIBILITY_PRIVATE=0;
    PendingIntent tap;
    static class Builder {
        final Notification n=new Notification();
        Builder(Context ctx,String channel) {}
        Builder setSmallIcon(int i) { return this; }
        Builder setContentTitle(String s) { return this; }
        Builder setContentText(String s) { return this; }
        Builder setCategory(String s) { return this; }
        Builder setVisibility(int i) { return this; }
        Builder setAutoCancel(boolean b) { return this; }
        Builder setContentIntent(PendingIntent i) { n.tap=i; return this; }
        Notification build() { return n; }
    }
}`);
  execFileSync("java", ["-m", "jdk.compiler/com.sun.tools.javac.Main", "-encoding", "UTF-8", "Probe.java"], {cwd:dir,timeout:15000,stdio:"pipe"});
  execFileSync("java", ["-ea", "Probe"], {cwd:dir,timeout:15000,stdio:"pipe"});
});
