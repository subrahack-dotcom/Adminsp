---
name: Parent balance uses the admin's own rupee rate
description: Parent shop balance is shown as its USD amount times the admin's saved "₹ for $1 of balance (users)" rate
type: feature
---
The Parent Shop balance is really in USD (e.g. $9.83). Its API also sends an INR figure at the parent's own rate (₹50) - never show or use that.
- INR shown = parent USD balance x the "₹ for $1 of balance (users)" value the admin saved in Settings, read fresh each time.
- No fixed rate in code (not 25, not 50); the admin can change it any time.
