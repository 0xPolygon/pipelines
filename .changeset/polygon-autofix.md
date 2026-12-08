---
---

Adds Polygon Autofix: `ai-platform-polygon-autofix.lock.yml`, compiled with gh-aw from `ai-platform-polygon-autofix.md`, fixes review feedback and failing checks with the Pi coding agent through OpenRouter. Each consumer passes `OPENROUTER_API_KEY` and picks its own `model` and `detection_model`. Wire it with `ai-platform-polygon-autofix-trigger.yml`. No existing caller changes (empty changeset, no package ships).
