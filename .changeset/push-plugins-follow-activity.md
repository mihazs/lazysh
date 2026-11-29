---
"@lazysh/push-registration": patch
"@lazysh/client": patch
---

fix(android): keep push registration working after the activity is recreated

After Android recreated the app's activity (a rotation, a theme or locale change, or a restored process) the push registration plugin kept the first, destroyed activity: Register finished as cancelled and the notification consent and private enrollment dialogs could not appear until the app was restarted. The plugins now use the activity in front.
