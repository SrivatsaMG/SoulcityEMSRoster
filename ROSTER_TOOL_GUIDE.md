# Soulcity EMS Roster Tool Guide

This guide explains what the roster tool is for, who can use each feature, and how to complete common tasks.

## 1. What the tool does

The Soulcity EMS Roster Tool is the central directory for EMS and Medical Command personnel. It lets the community:

- Browse responders and see their department, rank, assignment, unit ID, shift, status, certifications, and join date.
- Search and filter the roster.
- Open a responder profile.
- View the public radio communication guide.
- Sign in with Discord.
- Submit leave-of-absence and resignation requests.
- Allow authorized staff to maintain roster records and staff access.

Internal Discord IDs and internal notes are staff information. They are shown only to users with the appropriate access.

## 2. Public pages

### Roster

The roster is the tool's home page. It includes:

- Total responder count.
- Count of active, reserve, and leave-of-absence personnel.
- Search by name, rank, unit ID, and other displayed roster information.
- Filters for department, status, shift, and certification.
- Responder profiles.
- A link to the Soulcity Discord community.
- A link to the radio guide.

The displayed records are grouped by rank. Anyone can browse public roster information without signing in.

### Radio guide

The radio guide provides the EMS 10-codes, incident codes, color codes, radio status codes, and Hippocratic Oath used by the team.

### LOA and resignation page

Users sign in with Discord to open `/loa`. The page identifies the user's roster profile and shows:

- The user's current rank and department.
- Their LOA/resignation request history.
- Pending, approved, rejected, ended, and reinitiated request states.
- The name of the staff member who reviewed an approved request.

The page allows an applicant to submit a new LOA or resignation only when the request rules allow it.

### LOA/resignation applications

Users with **Manage requests** can open `/requests` from the roster navigation. This page is for staff to review submitted applications.

### Access control

Users with **Manage access** can open `/access`. This page is for managing access roles and permissions. It is also where the super administrator can run the one-time Google Sheet migration.

## 3. Discord sign-in

Click **Sign in with Discord** to authenticate. Signing in does not automatically grant roster-editing or management permissions.

Access is determined by:

- The built-in super administrator.
- Directly assigned permissions.
- Permissions inherited from assigned access roles.
- The Discord server role configured by the administrators, when enabled.

Effective permissions are calculated by combining direct permissions and permissions from all assigned roles.

## 4. Roster actions

The actions below are available only to users with the stated permission.

| Action | Required access |
| --- | --- |
| Browse, search, and filter the roster | None |
| View a public responder profile | None |
| Add a responder | Edit roster |
| Edit responder details | Edit roster |
| Remove a responder | Delete entries |
| Select multiple responders and move them to another department | Edit roster |
| Import Excel or CSV roster data | Edit roster |
| Arrange or hide roster columns | Arrange columns |
| Rearrange rank groups or repair the roster layout | Arrange columns |
| Edit ranks, statuses, departments, and department rank hierarchies | Arrange columns |
| View internal notes | View internal notes |

### Adding or editing a responder

An authorized editor can select **Add responder** or **Edit** in a roster row. Each responder can have:

- Name
- Department
- Rank
- Rank order
- Assignment
- Unit ID
- Status
- Shift
- Joined date
- Certifications
- Discord numeric user ID
- Internal notes

Certifications are entered as a comma-separated list.

Typical shift choices are **Day**, **Night**, and **Rotating**. Statuses and departments are configurable by roster-layout administrators.

### Removing a responder

A user with **Delete entries** can remove a responder. The tool asks for confirmation because removal cannot be undone.

### Moving several responders

When an editor selects responders with the checkboxes in the roster rows, a move panel appears. Select a destination department and confirm the move.

### Importing Excel or CSV

Authorized editors can import an `.xlsx` or `.csv` file smaller than 9 MB.

There are two import modes:

- **Append / update matching IDs:** Adds new entries and updates entries whose IDs match.
- **Replace the complete roster:** Removes the existing roster and replaces it with the imported records.

Use **Replace** only after confirming the spreadsheet is complete. The import form can also force every imported person into one selected department.

### Columns and rank structure

Users with **Arrange columns** can:

- Show or hide columns.
- Drag columns into a preferred order.
- Use arrow controls as an alternative to dragging.
- Move rank groups up or down.
- Configure ranks and rank order.
- Configure statuses and their colors.
- Add, rename, remove, and reorder departments.
- Set each department's rank hierarchy from highest rank to lowest rank.
- Repair layout ordering after rank or department settings change.

## 5. LOA and resignation actions

### For staff members

#### Apply for LOA

Select **Apply for LOA**, enter:

- Start date
- End date
- Reason

The end date cannot be before the start date. A user cannot submit another LOA while a pending or approved LOA exists.

#### Request an LOA extension

On an approved LOA, the applicant can request a later end date by providing:

- The new end date
- An extension reason

The extension remains pending and does not change the active LOA end date until a request manager approves it.

#### End an LOA

The applicant can end an approved LOA early. The roster status held before the LOA is restored, and the request is marked ended.

#### Submit a resignation

Select **Submit resignation**, enter:

- Effective-from date
- Reason

A resignation only needs a single date. The tool prevents a user from submitting another resignation until a request manager reinitiates the latest resignation.

### For request managers

A user with **Manage requests** can open **LOA/RESIGN Applications** to:

- View all applications.
- Approve a pending LOA or resignation.
- Reject a pending LOA or resignation.
- Add an optional decision note.
- Review pending LOA extensions.
- Approve or reject an LOA extension.
- Submit an LOA extension on behalf of an approved applicant.
- Reinitiate an accepted/approved resignation so the applicant can submit a new one.

Approving or reinitiating a resignation restores the member's prior roster state as applicable. The request manager can also end or manage the applicant's approved LOA through the request review page.

### Automatic LOA lifecycle

The scheduled daily LOA process runs at 08:00 UTC. It:

- Sends a one-day-before LOA reminder to the configured HR channel.
- Ends approved LOAs on their end date.
- Restores the staff member's previous roster status.
- Posts an end notice to the configured Discord LOA channel.

Discord notifications are configurable. Teams may also configure role tags and an optional bot for direct messages about LOA or resignation decisions.

## 6. Access and permission guide

Access can be assigned directly to a Discord numeric user ID or through a reusable access role.

| Permission | What it allows |
| --- | --- |
| Manage access | Create, edit, and delete access roles; grant or remove user access; view the access audit log |
| Manage requests | View and review LOA/resignation applications and manage approvals, rejections, extensions, and resignation reinitiation |
| Edit roster | Add and edit responders, import spreadsheets, and move multiple selected responders |
| Delete entries | Remove responders |
| Manage staff roles | Staff-role designation available in access configuration |
| Arrange columns | Arrange/hide columns, reorder rank groups, configure ranks/statuses/departments, and repair layout |
| Sync Google Sheet | Run authorized roster synchronization actions, including the one-time migration |
| View internal notes | View roster notes marked as internal |

Direct permissions and role permissions can be combined. Effective access is the union of both.

### Super administrator

The super administrator has unrestricted access, including:

- Roster editing and deletion
- Access management
- Request management
- Staff-role configuration
- Roster layout configuration
- Internal notes
- Google Sheet migration

The default owner Discord ID can be changed with `SUPER_ADMIN_DISCORD_ID`.

### Access roles

Access managers can:

- Create a role.
- Choose the permissions in that role.
- Rename or delete a role.
- Assign one or more roles to a Discord user.
- Review which users are assigned to each role.

Deleting a role removes its inherited permissions from all assigned users. Removing a user access row removes direct and role-assigned access unless the user is the super administrator.

### Access audit log

The access page keeps an append-only log of role and user-access changes. Each entry records:

- The actor
- Action
- Target user or role
- Timestamp
- Before state
- After state

The page shows the 200 most recent entries.

## 7. Discord notifications

The team can configure separate Discord destinations for:

- LOA submissions and decisions
- LOA extension requests and decisions
- One-day-before LOA reminders
- Ended LOA notices
- Roster changes

Roster change logs can include member names and before/after roster values, so the roster-change webhook should use a private staff channel.

## 8. Google Sheets migration

Google Sheets is a one-time migration source, not ongoing live storage. Supabase is the live roster database.

A super administrator can use **One-time Google Sheet -> Supabase migration** on the Access Control page after the migration environment values are configured. The migration copies the Sheet roster into Supabase.

Spreadsheet headers for migration are:

`ID`, `Name`, `Department`, `Rank`, `Rank order`, `Assignment`, `Unit ID`, `Status`, `Shift`, `Certifications`, `Joined date`, `Discord ID`, `Notes`

## 9. Privacy and operational rules

- Roster, LOA, access, and audit data are stored in Supabase.
- Supabase row-level security is enabled, and browser-facing policies are not used for these records.
- The server uses the service role key for database operations; browser users do not receive the key.
- Discord sessions use an encrypted, HTTP-only, same-site session cookie.
- Public roster data excludes Discord IDs and internal notes.
- Public reads may be cached briefly; cached data is refreshed after roster changes.
- The tool does not provide public roster uploads or document storage.

## 10. Quick task checklist

| I want to... | I should... |
| --- | --- |
| Find a responder | Use the search box or department/status/shift/certification filters |
| See responder details | Click the responder row or open their profile |
| Add or change staff | Sign in, obtain Edit roster access, then use Add or Edit |
| Remove staff | Obtain Delete entries access, open the roster entry, and select Remove |
| Move several staff at once | Obtain Edit roster access and use the row checkboxes and move panel |
| Change the layout | Obtain Arrange columns access and use Columns or Rank structure |
| Apply for leave | Sign in and open Apply for LOA |
| Submit a resignation | Sign in and open the Resignation tab |
| Review requests | Obtain Manage requests access and open LOA/RESIGN Applications |
| Give a teammate access | Sign in as a super administrator or access manager and open Access control |
| Use the radio codes | Open Radio guide |
