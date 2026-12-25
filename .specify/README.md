# Spec-Kit in SecuChat (Spec-Driven Development)

Dieses Repo folgt der Methodik von [github/spec-kit](https://github.com/github/spec-kit): Features werden als Spezifikationen **vor** dem Code geschrieben — mit messbaren Akzeptanzkriterien, die ein unabhängiger Prüfer ausführen kann.

## Struktur

- `.specify/memory/constitution.md` — Projektverfassung (bindend für alle Features)
- `.specify/templates/` — Vorlagen: `spec-template.md`, `plan-template.md`, `tasks-template.md`
- `specs/NNN-feature-name/` — ein Ordner pro Feature:
  - `spec.md` — WAS & WARUM: User Stories (P1/P2/P3), Akzeptanzszenarien (Given/When/Then), Requirements, Success Criteria
  - `plan.md` — WIE: Tech-Kontext, Constitution-Check, Struktur-Entscheidung
  - `research.md` — verifizierte Fakten, Alternativen, Entscheid (warum Option X verworfen wurde)
  - `data-model.md` — Wire-Format, Entitäten, Zustandsübergänge
  - `quickstart.md` — lokale Verifikation ohne CI
  - `tasks.md` — T001…-Checkliste, nach User Story gruppiert, `[P]` = parallelisierbar

## Workflow für ein neues Feature

1. Ordner `specs/NNN-name/` anlegen und `spec.md` aus der Vorlage füllen (Status: Draft).
2. Constitution-Check in `plan.md`: wird ein Artikel verletzt? Wenn ja: Complexity Tracking ausfüllen oder Spec anpassen.
3. `tasks.md` erzeugen; pro abgeschlossener Aufgabe Haken setzen, pro User Story am **Checkpoint** stoppen und testen.
4. PR referenziert die Spec; Merge erst, wenn die Akzeptanzkriterien erfüllt sind.

Optional: das offizielle `specify`-CLI (`uvx --from git+https://github.com/github/spec-kit.git specify init`) erzeugt zusätzlich agent-spezifische Befehle und Skripte (`.specify/scripts/`). Die obige Methodik funktioniert ohne CLI — Struktur und Vorlagen sind identisch.
