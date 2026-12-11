---
name: Standard Publishing Workflow
initialState: Draft
statusField: status
---

| Current State | Action | Roles | Next State |
| :--- | :--- | :--- | :--- |
| Draft | Save Draft [outline] | Owner, Editor, Publisher, Super User | Draft |
| Draft | Publish [primary] | Publisher, Super User | Published |
| Published | Save Changes [primary] | Editor, Publisher, Super User | Published |
| Published | Unpublish to Draft [outline] | Publisher, Super User | Draft |
| Published | Archive [secondary] | Publisher, Super User | Archived |
| Archived | Restore to Draft [outline] | Publisher, Super User | Draft |
