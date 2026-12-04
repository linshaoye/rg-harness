---
description: "Sidebar pages for GitLab project management, tool switches, and system prompt editing."
kind: "package-reference"
---

# @deepseek-ai/dsh-client-ui-admin-console

English | [中文](README.zh.md)

## Summary

Adds two entries to the sidebar, each opening its own main panel. The Admin console page manages GitLab projects (name, description, repository URL, token, and the update, commit, push, and delete actions) through `ctx.projectCatalog` remote methods. The AI console page lists every registered tool grouped by category with a one-line note, the assembled system prompt, and the saved instruction text; it switches individual tools off or on, edits, closes, or restores prompt sections, and saves instructions that append to or replace the system prompt.

## Use this package

Enable the bundle in Plugins, or add it to a profile:

```yaml
- id: ui-admin-console
  name: '@deepseek-ai/dsh-client-ui-admin-console'
```

## Model Experience

### Tool switches, prompt sections, and instruction text

#### What the model sees

The AI console page switches tools off for every Agent. A switched-off tool stays in the page's list with its switch off, so it can be turned back on after a restart; the model's tool list omits it, and a call to it is refused with `ADMIN_CONSOLE_TOOL_DISABLED`. Each prompt section can be edited into replacement text, closed, or restored to its default. A closed section is withdrawn from the assembled prompt, and an edited section sends its saved text literally instead of its assembled text. The saved instruction text is appended after the built-in sections, or replaces the whole prompt when **Replace** is selected.

#### Token effect

The saved instruction text adds its own tokens to every later request. Closing a section removes its tokens, and an edited section sends its saved text instead. Switching a tool changes the declared tool schemas without adding instructions.

#### KV Cache effect

A saved instruction, a changed tool switch, or a changed prompt section alters the next request's system prompt or tool declarations, so that request starts a new cache prefix.

## Known Limitations and Deferred Work

- A switch applies from the next assembled request; a request already in flight keeps the tool declarations it started with.
- Update is `pull --ff-only`, so a diverged checkout fails instead of merging or rebasing; commit stages every change including untracked files, and push sets the branch's upstream on `origin`.
- Delete removes the management record and this service's stored token but keeps the checkout directory; a project the profile declares returns to the list after a restart.
- The page lists the saved switches, not per-Agent restrictions that other plugins impose; the tool list is the registration directory, so a restricted tool still appears.
- The tool list covers the composition's unscoped registrations, every declared preset, and every live Agent; a tool only one preset or Agent can call still appears.
- Group titles and one-line notes cover the tools the page's locale names; any other tool shows its model-facing description alone.
- Instruction text and section edits live in this plugin's profile entry, so the page is read-only in a composition without the Loader and its settings service.
- The `complete` section and this plugin's own instruction section are not editable: the first must keep its complete-prompt role, and the second is written in the instruction field.
- Replacement is refused while another plugin contributes a complete prompt section.
