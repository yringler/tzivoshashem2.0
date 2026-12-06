# Parsing `getMissionPage.php`

Server-rendered HTML fragment (Bootstrap 3 + jQuery). Everything needed is in element IDs/attrs.
Reference implementation: `src/parseMissionPage.ts`. Fixture: `samples/getMissionPage.response.html`.

## Page skeleton

```html
<header> … <div class="item" data-date="26-12-06">            <!-- YY-MM-DD of "today" in view -->
  <span class="hebrew">וַיֵּשֶׁב</span>                           <!-- parsha -->
  <div class="date">Dec 4 - Dec 10 / <span class="hebrew">כ"ד כסלו - ל' כסלו</span></div>
  <a id="previous" href="../mobile/missionsNew.html?id=10001&d=2461378">  <!-- prev-week nav -->
</header>
<a id="printLink" href="/mission_report/newParentPrint.php?id=10001&admin=…">

<div class="panel panel-default">                              <!-- one per section -->
  <div class="panel-heading"> … Waking up like a Chayol</div>
  <div class="panel-body dailyPanel"> <ul> <li class="task daily"> … </li> </ul>   <!-- daily section -->
  <div class="panel-body">            <ul> <li class="task"> … </li> </ul>         <!-- weekly section -->
```

Sections seen (Chanukah week 5787): Report Your Missions Daily · Waking up like a Chayol · Davening
like a Chayol · Going to sleep like a Chayol · Say the 12 Pesukim · Sometime during the week ·
Preparing for Shabbos · Shabbos Mevorchim · Shabbos Davening · During the Shabbos Meal · חנוכה ·
מבצעים · Learn the 12 Pesukim · Teach the 12 Pesukim · Mechunachim · Recruits.
Sections vary week to week (holidays, Mevorchim) — never hardcode.

## Mission row (`li.task`)

```html
<li class="task daily">                                       <!-- "daily" class ⇒ 7-day grid -->
  <div class="rowImg"><img src="../mission_report/campaignLogos/Chitas.svg"></div>  <!-- campaign -->
  <div class="mediumPic"><img src="../mission_report/color/9Tehilim-_boy.jpg"></div> <!-- optional -->
  <div class="short"><span class='mandStar'>*</span> Daily Tehillim</div>          <!-- name; * = mandatory -->
  <div class="long">I said (my kappitel and) my daily תהלים (after Davening).</div>
  <div class="dailyBoxes"><table><tr> <td>…</td> ×7 </tr></table>
    <div class='mandatoryImg'><img src="../mission_report/5of7stickers/chitas 5 of 7.png"></div>
```

Weekly rows have no `daily` class; their control is in `div.actions`.
Weekly rows in date-limited sections carry `data="<startJdn>:<endJdn>"`.

## Controls → state

| Selector | Kind | IDs | State |
|---|---|---|---|
| `span.dMark > span.dMarkID[id="T:D:S"]` | daily box | T=task, D=day JDN | S=`0`/`1`; sibling `span.unchecked`/`span.checked` |
| `span.dMark > span.unchecked` containing `M`/`T`/`W` text, no dMarkID | future day | — | not writable yet |
| `span.unavilable-box` (sic) | not applicable that day | — | — |
| `input.textInput[id="T:D"]` | number | | `value` attr (absent = empty/0) |
| `input.box-check.weekly[value="T:D"]` | weekly checkbox | `id`=T | `checked` attr |
| `input.box-check.weekly[value="T:D:M"][disabled]` | 12-Pesukim tester item | M=mechunach | read-only |

Daily grids are always 7 `<td>`s, Friday → Thursday. Column index i ⇒ JDN = weekStartJdn + i.
Week start JDN = the smallest day ID present (or derive from `data-date` → JDN, then back to Friday).

### Daily-number rows
"Say the 12 Pesukim" is a `li.task.daily` whose 7 cells hold `input.textInput[id="T:D"]` instead of
dMarks (one per day, all 7 days present).

### Quotas
Shabbos Mevorchim rows show `<span class='tQty tehillim'>12</span>` (kapitlach) and
`<span class='tMin tehillim'>43</span>` (minutes); `<span class='age' id='9'>`.

## Gotchas
- Malformed attributes exist (`style="…"  font-size: 12px;"`) — use a forgiving parser
  (node-html-parser / cheerio / parse5), not XML.
- Inline `<script>`s are interleaved in cells (`$('#panel_31 #checkAll').remove()`); ignore.
- Hebrew + English mixed; `.short` text needs `.trim()` and the `*` removed.
- The response also embeds the admin key (Print link) — never log raw responses.
