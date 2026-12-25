# Pterion

Live: https://pterion.online/

A browser-based 3D atlas of the skull, the dura, the brain and ventricles, the cranial nerves,
and the head's arteries, veins and dural sinuses.

## Run

Double-click `start.command`, or from this folder:

    python3 -m http.server 8137

then open http://localhost:8137. Everything is local; no internet connection is needed.

The page opens on a choice. **Train** is the simulator, described under Controls. **Compete** is
described further down. `#train` and `#compete` in the address go straight to either.

On phones and tablets, which have far less memory, the page draws at no more than 1.5 device
pixels to the CSS pixel, without shadows, and the shaders that draw cut walls take fewer steps
(`LOW_POWER` in `src/carve.js`). `?quality=low` or `?quality=high` in the address overrides the
guess. Shadows are off because a Pixel 10's PowerVR chip loses the graphics within seconds of
drawing them (measured on the phone). For speed, a phone leaves out what cannot be seen: everything
inside the skull while the dura is whole (0.7 of 3 million triangles are drawn with the skull
closed, about 1 million with a flap out), once the dura is cut whatever inside lies outside the cut's
outline on the screen (1.2 to 2 million, by angle), and the deep brain while the cortex is whole (`unseen` in `src/main.js`; checked pixel
for pixel against drawing everything, from 54 directions in each state). The pia, which shows only where brain has been
taken, is left out until then on every device. Each voxel volume is sent to the graphics card only
once something has been cut into it, and what a stroke changes is sent once a frame, not with each
step of the tool (`flushVolumes` in `src/carve.js`). On a PowerVR chip (Pixel 10) a changed volume
is sent whole: measured on the phone, its driver loses the graphics within about 400 changes to
part of a 3D texture, and never did when the whole was sent (`sendCells`). If the browser takes the graphics context away, the page asks
for it back and redraws what was there, from then on at one pixel per CSS pixel on a phone
(elsewhere, after a second loss and without shadows); the notice says what the page was doing,
and the next visit keeps it. If the browser gives the page no 3D graphics at all, which Chrome
does to a site after its graphics have crashed there, the page says so and shows that record.

## Controls

| Action | How |
| --- | --- |
| Rotate / pan / zoom | Drag / Space-drag or right-drag / scroll or pinch |
| On a touch screen, with two fingers | Slide to pan, pinch to zoom, twist to spin the view in-plane; all at once, and with a tool on as well |
| Select a structure | Click it, or click its name in the list; click again to deselect |
| Remove the selection | Remove button, Delete or H |
| Bring it back | Undo remove (Z), its checkbox in the list, or Restore all |
| Vessels on or off | V, or the Vessels switch |
| Dura, brain, ventricles, cranial nerves on or off | Their switches in Layers |
| Large, small or extracranial arteries, veins and nerves | The Large / Small / Extracranial pills in Layers |
| Show the large vessels and nerves only, or the small ones inside the skull too | Major only (M) |
| Spin the view in-plane (roll about the line of sight) | Shift + drag |
| See vessels through bone | Skull opacity slider |
| Cross-section on or off | C |
| Move the slice | Scroll, the Position slider, or arrow keys (Shift = 5 mm) |
| Turn the slice by hand | Set Drag turns to Cut plane (R) and drag, or hold Option/Alt and drag |
| Turn the slice about one axis | In Cut plane mode, drag one of the rings |
| Turn the slice by angle | Tilt by angle sliders |
| Look square-on at the cut | Face cut (F), or pick a View from side |
| Lift out a bone flap | Craniotome (K): drag a loop on exposed bone |
| Drill bone away | Burr (B): press and drag on bone; hold still to go deeper |
| Open the dura | Dural knife (D): drag across exposed dura; a C-shaped or crossing cut reflects the flaps |
| Take brain away slowly | Aspirator (U): press and drag on brain where the dura is open; Size sets the tip |
| Close a vessel | Bipolar (P): press on an artery or vein; what lies distal to that point goes with it |
| Make the craniotome cut lines, from burr holes and bone edges | Advanced craniotome, under the tool buttons (off by default) |
| Undo a cut or a removal | Undo (Z) |
| Put all cut bone, dura, brain and vessels back | Restore anatomy |
| See what the tools touched | Tool log, under the tools; Save writes it to a file |
| Point something out | Arrow (A), then drag from the tail to the tip; click an arrow, or press Delete for the last one, to delete it; Clear arrows deletes them all |

Teaching arrows are drawn over the view for pointing things out in Train; Compete has none.
The tip of an arrow is pinned to whatever is under it and the tail to the same depth, so the
arrow keeps pointing at the same structure while the head is turned or zoomed. While the
Arrow button is on, a drag draws rather than turning the head (right-drag still pans, and the
scroll wheel still zooms); Esc or A puts the pen away. Arrows are not saved.

The atlas opens with every artery, vein and cranial nerve inside the skull showing, large and
small, so that nothing there can be harmed that cannot be seen. Outside the skull, the orbit
included, only the large ones show; the Extracranial pills bring in the rest. Restore all goes
back to this starting set. The branches of the oculomotor nerve to the eye muscles count as large, so that it reaches
the orbit as the trochlear and abducens nerves do. Each small vessel and nerve has a `zone` in the atlas (`skull`, `orbit`
or `outside`, from `zone` in `tools/build_data.py`). An operation in Compete starts from the same
set and may add to it (`show` in `tools/build_compete.py`, by name, `group:` or `zone:`): the
orbitozygomatic adds the small arteries, veins and nerves of the orbit.

Neck vessels are off by default: the common carotid, the external carotid trunk, the
extracranial parts of the internal carotid and vertebral arteries, the jugular veins, and the
part of any other vessel that hangs below the skull base behind the jaw. They have their own
entries under Neck arteries and Jugular and neck veins, and switch on and off with the
Cervical spine group. The internal carotid is cut at the carotid canal and the vertebral
artery at the foramen magnum (`SPLIT` in `tools/build_data.py`); the general neck zone is set by
`NECK_Z` and `NECK_Y` in the same file. The cervical spinal cord and the neck parts of cranial
nerves IX to XII behave the same way.

With a bone tool on, a drag that starts on the head uses the tool and a drag that starts off it
turns the head. A stroke may start over dura or brain: the tool does nothing there and cuts once
it is dragged onto bone, so leftover bits of bone can be painted away from inside an opening,
and a craniotomy can be extended with a half-moon loop that starts and ends over the dura. A two-finger drag on the trackpad also turns the head while a tool is on (pinch or
Ctrl + scroll still zooms, Shift + scroll still moves the slice). The craniotome switches itself
off after each flap; the burr stays on until you press B or Esc. Cut bone is not carved out of the meshes: it is recorded
in a 0.8 mm voxel volume that the bone shaders read (`src/carve.js`), so cuts are instant and can
be undone. Cuts are saved in the browser and are still there after a reload or the next visit,
until you press Restore anatomy or Restore all; the undo history, the view and which structures
are shown are not saved.

The selected or hovered bone is drawn with a black outline, so its edges can be told apart from
the bones next to it. Its cut faces are part of it: on a cross-section, and on the walls of a
craniotomy or burr hole, the highlighted bone's share of the cut takes its colour and the same
outline.

Both bone tools work on bone you can see. Dura and brain that are displayed and lie between
you and a piece of bone stop the tool, so a burr that has gone through the skull meets dura
rather than the far side of the head, and deep bone (the anterior clinoid from a pterional
opening, say) can be drilled at any depth once nothing covers it: hide or remove the dura or
gyri in the way, as you would retract them. Only when no dura or brain is displayed at all is
there nothing to stop a tool; it is then kept within 70 mm of the first bone surface, more when
zoomed in or with a small burr (`reachable` in `src/main.js`).

The contents of each orbit stop the tools in the same way, so a burr or craniotome that has come
through the lateral wall does not go on into the medial wall. They are not drawn, and like the
rest they count only while dura or brain is displayed. The shape is worked out from the skull itself (`tools/build_orbits.py`): the hollow of
the orbit, 1 mm off the bone, and a 24 mm globe placed from the front end of the optic nerve.

After every stroke of either tool, with Advanced craniotome on or off, bone that is no longer
joined to the skull is removed, down to slivers of surface left at the edge of a cut.

Holding the burr still takes it steadily deeper. It stops when it breaks through into a space
(press again to carry on with the bone you can now see behind), and when the cursor is over a
hole or over dura it works on the rim if the ball touches it. The smallest burrs are about the
size of the 0.8 mm grid the cuts are stored in, so they always take at least 0.9 mm at a touch.

The burr can open the dura. Taking the last of the bone off it does it no harm: the ball rides with
half its radius sunk into what it cuts, so it always comes through a little, and the dura gives.
Pressed in more than half a millimetre further than that (`duraStands` in `src/main.js`: 2 mm for
a 6 mm burr, 3 mm for a 10 mm one), it opens the dura right through, as wide as the ball is there,
0.4 seconds later or when the stroke ends. Bare dura with no bone beside it is never drilled,
however long the burr is held over it. The holes are kept in a second voxel volume and are undone,
saved and put back with the bone. In training, dura whose layer is off has been held back and is not
opened; in a Compete run it is there whether it is displayed or not. The craniotome does not open dura.

The dural knife opens dura the way it is opened in theatre. While you drag, a slit about 1 mm
wide (`SLIT` in `src/main.js`) opens under the blade and shows the brain beneath it. When you let
go, the cuts made so far are read together: the ends of a C or a U are joined by a straight line,
and the flap inside it is reflected and hidden. A straight cut is only a slit. A second cut across
it makes a cruciate opening: the four triangles between the limbs are reflected. A cut that closes
on itself removes what it encloses. A flap has to stand at least 3 mm off the line joining its ends
(`BULGE` in `src/flaps.js`), so a slightly curved straight cut stays a slit; where that line is under 15 mm long, as in the
sella, a fifth of its length is enough, down to 1.2 mm (`BOW`, `LEAST`). The blade goes straight through the dura, however
slantwise it is seen. After each stroke, dura that is cut off all the way round goes, whether by cuts or by the edges of
openings already there (`src/durascraps.js`). The knife works on dura
you can see, with no bone or brain in front of it. A stroke stays on the sheet it began on: it does not go through its own
slit to dura behind, or off an edge to dura more than 10 mm further away (`KNIFE_DROP`). It cannot reach the brain or the cortical
vessels under the dura; the tool log records only the sinuses and meningeal vessels it crosses.
Crossing a great venous sinus with it is a critical event (see Compete), and a note says so.

The meningeal vessels and the sphenoparietal sinus run on the outside of the dura (`duraTakes`). Where the knife's
blade or the burr goes through the dura under one, it is cut there, and goes with everything distal to it as with the
bipolar; the log lists it as `divided`. What lies on a flap is not cut: it folds back with the flap, whole and out of
sight, and what lies beyond the flap stays (`foldWith` in `src/bipolar.js`); the log lists it as `onFlap`. In a
Compete run a meningeal vessel costs nothing beyond the dura itself, and the sinus only where the blade cuts it. The
other sinuses do not go. Hiding the dura is not opening it, and leaves them where they are. Until the dura is open the burr
goes over the arteries among them without cutting them; a Compete run takes a point for each branch it gets that deep into.

The dura in the atlas is two faces about 2 mm apart with nothing between them. Where it is cut, the edge is filled in
(`src/duraedge.js`), so that it looks like the one sheet it is.

Once the dura is open, brain can be taken away. The aspirator melts it slowly, at about 0.3 mm a
touch and no more than one touch every 70 ms (`CUSA_BITE` and `CUSA_EVERY`), with a tip of 1 to
3 mm radius. The burr also drills brain where the dura is open, much faster: the ball sinks in by
three quarters of its radius at a touch (`BRAIN_BURR_SINK`). Neither tool works through dura that
is whole. Removed brain is kept in a third voxel volume (`src/braingrid.js` records which part of
the brain each cell belongs to), so the walls of a cavity show grey and white matter and the
ventricles where the cut has reached them. After every stroke, brain that has been cut free on all
sides is lifted out, as loose bone is: cut round the anterior temporal lobe, for instance, and it
comes away, and so does a piece of 1 cm³ or more that hangs only by a shred (up to 1.6 mm). The vessels that run nowhere but
on a piece of that size go with it (`goWith` in `src/bipolar.js`). Two parts that only touch across a fissure do not hold one another (`apart` in
`src/braingrid.js`): the hemispheres, the frontal and temporal lobes, and the cerebellum and brainstem
against the lobes. In a few places white matter lies bare on one bank of the Sylvian fissure; that counts as the fissure too (`leak`). Knife cuts and resected brain are undone, saved and put back with the bone.

The pia is not a layer to show or pick, but the tools know where it is. The aspirator goes straight
through it from the surface, but is stopped by it from within, on the side that looks at brain and
shows red (`fromWithin`), so that a gyrus can be emptied and its pia left standing, with the vessels
and the next gyrus behind it. Held on one spot of the red side for half a second (`PIA_MS` in
`src/main.js`; a vessel takes a second, `LEAN_MS`), the tip goes through, making an opening of its
own width. The check starts from the surface the tip is on, so the last sliver of a gyrus does not let it past the pia behind
(`piaBars`), and it goes by the grid as well as by the sheet of pia, which has fine cracks along the edges of its pieces (`seamAlong`).
A nerve lies outside the pia: one behind whole pia, or behind brain, is not reached (`hidden`). Once a held tip has opened
pia, it goes straight on into what lies behind, brainstem and nerves included. Where pia has been opened is kept in a fourth voxel volume, and is undone, saved and put
back with the rest. The burr goes straight through it, and brain that comes away in a piece of 1 cm³ or more takes
its pia with it. Smaller crumbs come off the pia they lie on, which stays (`bornePia` in `src/pia.js`). After every stroke that takes brain,
any crumb still hanging in the cavity goes as well (`scraps` in `src/braingrid.js`). Going into one gyrus
from its surface leaves the pia of the next one whole. The hold applies whenever the brain is on display, but not against a gyrus that is
hidden. It is never logged or charged for, and Compete leaves it out but for the temporal lobectomy. Where the atlas divides
two gyri that are really continuous, there is pia between them too, and it stops the aspirator there
as well.

Once pia has been opened, the edge of that opening is smoothed (`src/pia.js`): thin shreds and spikes beside it go, and small
scraps it has cut off. That goes at most 1.6 mm past what the tool opened, never touches pia that has brain under it,
and never opens pia of itself: brain can be taken from under it for as long as you like, and it stands until the tip is held on it.

The choroid plexus is not brain: it stays where it is when the brain round it is taken, and it stops
the aspirator (`plexusUnder` in `src/main.js`). In the temporal horn it ends 5 cm behind the temporal pole, about where a
lobectomy stops (`tools/build_plexus.py`), and the anterior choroidal artery and inferior choroid vein pass the choroidal fissure there (`tools/build_choroidal.py`).

A vessel stops the aspirator: no brain is taken through it until it has been coagulated. The aspirator
is gentle on it. Only held on one spot of a vessel does it tear it, after 1 second whatever its width
(`leanOn` in `src/main.js`); a tip that moves on along it does not. Nor does it reach a vessel behind what it rests on, or far
below where it is working (`touchesVessel`): the pituitary protects the sinuses behind it. The burr goes
straight through any vessel it is 1 mm into; one lying on the dura gives way when the dura would, and a
venous sinus is opened but not cut in two. Either way the vessel goes there with everything distal to
it, as with the bipolar, and counts as harm. Vessels and nerves outside the skull, if they are
displayed, go in the same way where the burr or the craniotome comes through them, and cost nothing.
The log lists all of these as `severed`, and Undo brings them back with the stroke.

The bipolar closes arteries and veins. Press on one and it goes there, with everything distal to
that point; a branch left with no other way to fill, or a vein with no other way to drain, goes too,
while one with a second route (through the circle of Willis) stays. The vein of Labbé drains back into the
transverse sinus, so closing it takes all of it in front of that point; the Sylvian veins it meets stay. "Distal" is away from the heart for an artery and away from the sinus it drains to for
a vein. The app works that out from the meshes when the tool is first picked (`src/vesseltree.js`): it
joins the vessels end to end from the neck upward and measures the way along them. Where the way is
not known, only about 4 mm either side goes. The same is so of the Sylvian veins, which drain either way: only
the stretch that is pressed goes. The small forked one over the temporal lobe (FJ5196) is an exception: it goes from that point to its tips. The bipolar reaches what can be seen, not through bone,
brain or whole dura.

The great venous sinuses show through the outside of the dura as a faint blue band. Pointing at the
band, or using the bipolar on it, is doing so to the sinus in it. With the dura hidden, or seen from
inside it, they are drawn as any other vein. The cavernous sinuses lie on the inner side of the vault's
dura and have a leaf of dura of their own over them, which shows the band toward the brain. It covers the
nerves in their walls too, and goes on backward as Meckel's cave.

The dural knife and the aspirator are offered in training and in Compete's temporal lobectomy, not in its bony operations.

The tools are not used on a cross-section: turning it on goes back to Inspect, and the tool buttons
are greyed out until it is off.

If the files change while the page is open (after an update), a note at the bottom offers a
reload.

"Large" arteries are the common and internal carotids, vertebrals, basilar, A1 and A2, M1 and M2,
P1 and P2, the main trunks of PICA and AICA, and the communicating arteries. "Large" veins are the superior and inferior sagittal, straight, transverse,
sigmoid, cavernous and petrosal sinuses, the confluence, the internal jugulars, the vein of Galen,
and the internal cerebral and basal veins. The lists live in `tools/build_data.py`.

A craniotome loop that crosses itself removes everything the line went round (the union of
its lobes), with no island left where they overlap.

The craniotome cuts at most 1 cm of bone, measured along your line of sight from the outer
surface under each point of the loop (`CRANIOTOME_DEPTH` in `src/main.js`). Thin vault bone is
cut through; where the loop crosses thick bone, such as the sphenoid wing in a pterional flap,
the outer centimetre comes away and the deep part stays. Cutting the same place again takes
another centimetre; use the burr to work the rest down.

### Advanced craniotome

Tick Advanced craniotome and the craniotome works as it does in theatre. It is off by default.

- The craniotome is a side cutter, so a stroke has to start where the bone has an edge to come
  at: a burr hole or an earlier cut that is open all the way through, or an edge the skull has
  of its own. A suboccipital craniectomy can be run straight up from the rim of the foramen
  magnum with no burr hole. The bone beside the edge has to face you: the outline of the vault
  seen from the side is not an edge. Pressed on bone anywhere else, the stroke is refused; the
  cursor shows a no-entry sign there.
- A stroke can also start anywhere on displayed dura or brain. Nothing happens until it is
  dragged to an edge the footplate can go under, and from there it cuts.
- The footplate has to fit: a burr hole takes the craniotome only if it is at least 6 mm wide
  and 8 mm long (and through, or about as deep as half its width). An 8 mm burr does it in one
  press; a 6 mm burr has to be moved 2 mm to make a slot. A cut that runs from such a hole can be picked up anywhere
  along its length; a hole or a groove made with a small burr cannot, and a label says so.
- A stroke cuts a line 2.4 mm wide along the path you drag, not a loop, and always right
  through the bone.
- The blade is 1 cm long (`CRANIOTOME_DEPTH`). Where the bone ahead is thicker than that along
  your line of sight it stops dead and a note says so; nothing is cut there, not even a groove.
  The blade stays where it stopped and still follows the cursor wherever the bone is thin
  enough, so it can be steered round. Look at the bone square-on: seen at a slant it measures
  thicker. Thin the thick stretch with the burr, or drill it through, and carry on from there.
- Nothing lifts out until a piece of bone is cut free all the way round and all the way through.
  After every stroke, of either tool, the bone beside the new cut is followed through the 0.8 mm
  grid (`src/bonegrid.js`); a piece that no longer reaches the rest of the skull comes away, and
  the largest piece always stays. Bones joined at a suture count as joined.
- Bone the blade would not cut still holds the flap. In a pterional flap that is the sphenoid
  ridge, which also joins the flap's inner surface behind the keyhole: drill it with the burr.
- The craniotome stays on from stroke to stroke and switches off once a flap of 1 cm³ or more
  has come away. One Undo puts back a stroke and any flap it freed.

### Tool log

Every stroke of a bone tool is recorded: the tool, how long it took, the bone removed (mm³, by
bone), any bone that came free, whether thick bone stopped the craniotome (`blocked`), and every soft structure the tool touched, with how far into
the tool it reached (mm, at most the tool's radius). The burr is tested as its ball; the
craniotome as a footplate 2 mm thick running just under the inner table, for which the dura
does not count. Dura covers what is under it: a structure is touched only if nothing but open space
or opened dura lies between it and the tool, and for the brain and the vessels on it the dura
right over the spot has to be open as well, because some of those vessels come through the dura's
surface in this data (`touch`). The venous sinuses and meningeal vessels are in or outside the
dura and are not covered. `torn` is how much dura the stroke opened, in mm². In training, dura that
is not displayed covers nothing. Structures that are not displayed are tested too and marked `shown: false`, so a
vessel can be scored without being visible. That includes scalp vessels and nerves outside the
skull, which a burr on the outer table will touch; filter them by name or `group` when scoring.
Strokes refused in advanced mode, undos, restores and changes to what is displayed are recorded
as well.

The panel shows the last stroke and running totals for what is displayed. Save downloads the
whole log as JSON; it is also at `atlas.log.events` in the console, with `atlas.log.summary()`
for the totals and `atlas.setAdvanced(true)` to switch the mode. An undone stroke stays in the
log with `undone: true`. The log is kept for the page only: a reload starts a new one. It
records contact with structures in the atlas, so entering a space that has nothing in it, the
orbit for one (its contents stop the tools but are not logged), leaves no mark beyond the names of the bones that were cut.

"Large" nerves are the twelve cranial nerve trunks (the olfactory tracts, and the optic nerves,
chiasm and tracts, for I and II) and the three divisions of the trigeminal. Everything else,
including the olfactory filaments, is "Small", or "Extracranial" if it lies outside the skull.

The brain is listed by lobe (each gyrus is its own structure), then white matter and
commissures, basal ganglia, thalamus and hypothalamus, brainstem and cerebellum. On a cut each
tissue has its own fill: white matter pale, cortex pink, deep nuclei and brainstem darker,
CSF spaces blue, choroid plexus red, dura violet, nerves yellow. The small hypothalamic nuclei
are off by default. The pia is part of the cortex to look at: the brain's outer surface is drawn a
little whiter where there is pia on it, and where the brain under whole pia has been taken that same
surface stays (`injectResect` in `src/carve.js`). The inner side of it, seen from within, is pale red (`injectUnderside`).
Pointing at either names the gyrus it is on. Nerves and vessels are too thin for the black outline, so they are tinted
when selected but not outlined.

With the section tool on, the scroll wheel moves the slice. Pinch or Ctrl + scroll still zooms.

## Compete

A person or an AI agent performs one operation against a clock, and the result goes on a
leaderboard. There are four operations, all on the right: pterional, orbitozygomatic, far
lateral and temporal lobectomy. Each has its own leaderboard, for humans, agents or both.

- Anyone can try a **Dry run** locally without signing in (full scoring, never submitted). To
  submit runs to the leaderboard, sign in (Google, GitHub or a code sent by email, through Clerk)
  and choose a unique username. The account button at the top right of the lobby opens My Account
  (`#compete/me`): figures, the score over time and the best and latest runs, for each operation,
  theirs or their agents', and the account's agent keys. An agent needs its person's agent key to
  submit runs under their account, and may be given a nickname, shown on the boards before its
  model. Each browser has its own key, which the page puts into the prompt. Setting accounts up:
  `server/README.md`.
- An agent is given `compete/agents.md`, which tells it how to operate through `window.pterion`
  (there when the page is opened with `?agent`). The page writes the account's agent key and the
  operation into the file, or into a prompt to copy. The agent gives its model name; the
  leaderboard shows it, and "agent of" the account's username.
- Two bars run during the operation, and the score is the two added up. Progress starts at 0 and
  reaches 50 with the bony work. Safety starts at 50; harm takes from it, and time drains it by 5 a
  minute from the first second (1 in the temporal lobectomy). If it reaches 0 the run ends with a score of zero, as for a critical
  event (ten minutes do that by themselves).
- A run can be handed in once progress reaches 25, because safety alone would score 50 for an
  untouched head.
- Drilling bone off the dura costs nothing. Opening the dura costs 2 points and 2 more for each
  square centimetre, at most 8, and only where it is open can what it covered be harmed.
- In the pterional, orbitozygomatic and temporal lobectomy a full frontotemporal bone flap (about 11 by 9 cm: `FLAP` in
  `tools/build_compete.py`) may be taken whatever the operation needs of it. Past that the first 10 cm³ are free and the rest 1
  a cm³, at most 20 (`STRAY` in `src/compete/score.js`), so that only a great deal of bone in the wrong place counts. In the far
  lateral it is 2 a cm³ outside the field, from 1.5 cm³ on.
- Closing a vessel with the bipolar is charged by how wide it is at that place (`closing` in
  `src/compete/score.js`): next to nothing for the last branches, at most 1.4 for any small vessel, and up to
  12 for a trunk or the Sylvian veins, but for their side branches over the frontal and temporal lobes (FJ5195, FJ5196), which are small ones. A vein of Labbé counts as a trunk from 6 cm behind the temporal
  pole on, and as a small vessel nearer the pole. A vein of Trolard costs 10 within 2 cm of the superior sagittal
  sinus and counts as a small vessel further out. The front third of the superior sagittal sinus costs 8,
  and the sphenoparietal sinus 5 near the midline (in the temporal lobectomy 1 on the lateral convexity, and 8 from the temporal pole inward, which is within 38 mm of the midline). The blade of the dural knife through a sphenoparietal sinus costs 8, or nothing more once the bipolar has closed it; a sinus that folds back on a flap is not cut and costs nothing. The meningeal vessels, the sphenoparietal
  sinus on the convexity, and the inferior sagittal, occipital, marginal and petrosal sinuses cost nothing.
- Small vessels and nerves that an operation does not display are not charged for.
- A critical event ends the run. The score is zero, and that goes on the leaderboard. These are critical:
  a tool 1 mm into an internal carotid, a vertebral or the basilar artery, or the bipolar on one; the
  bipolar on the superior sagittal sinus behind its front third, or on the confluence or a transverse,
  sigmoid or straight sinus; the burr deep in any of those sinuses, the front third too. Deep is where
  the burr would go through dura: 2 mm for a 6 mm burr, 3 mm for a 10 mm one, 1.5 mm for one of 3 or 4 mm
  (`sinusStands` in `src/compete/score.js`), since taking the last bone off a sinus already sinks the
  ball a little way into it. Short of that, and for the craniotome, a sinus costs what any large vessel does. In training, which has no score, a note names it. There the dural
  knife through any of those sinuses (the front third too) is critical as well, and so is the aspirator
  in the brainstem or spinal cord.
- The temporal lobectomy is the one operation inside the brain (`soft` in its json), and has rules of its own. The
  opening earns 5 of the 50 points. The lateral temporal lobe to 4 cm from the pole earns 15, and 8 more if it comes out in one
  piece of 15 cm³; the hippocampus 8, the parahippocampal gyrus and the uncus 5 each, the lower third of the amygdala 4. From 4 to 5 cm
  is free, and so is white matter within 4 mm of the temporal lobe, where its stem is cut; further back costs safety, as does brain outside the temporal lobe: 3 a cm³ past the first 0.5, but for the cortex
  of the frontal lobe and for the insula 8 a cm³ past the first 0.1, at most 15 each (`CORTEX` in `src/compete/score.js`). The deep nuclei cost a good deal, and
  the putamen, globus pallidus and optic tract are critical. Opening the dura costs nothing, and time takes 1 a minute.
  The uncus is no part of the atlas: it is the medial side of the parahippocampal gyrus in front (`temporal_lobectomy` in `tools/build_compete.py`).
- In a run the craniotome is always the advanced one, bone cannot be put back or hidden, and
  there is no cross-section until the run is over. Cuts made in training are kept apart and are still there afterwards.

Every run is recorded and can be watched from the leaderboard on the head itself, at the speed it
was made or at two or four times that. Pauses are passed over unless the viewer asks for them; the
clock still shows the time they took. The camera follows the surgeon's until the viewer turns the
head. What is kept is not video but the bone (and dura, brain and pia) each stroke took and how the tool and the camera moved
(`src/compete/film.js`), so it is small, and nothing but this head can be shown. The movement only
decides in which order the bone goes (`src/compete/wear.js`): every stroke ends with exactly the bone
that was scored. A replay also works
the score out again, and says so if it is not the one that was handed in.

The cross-section can be used in a replay, and on the head after a run (`state.review` in `src/main.js`). Switching it on stops the
replay at that moment and leaves the camera to the viewer. The time can still be moved with the section on; Play switches it off and
goes on, from the surgeon's view if it was that before.

The detailed scoring (`src/compete/scoring.js`) lists what each part of the operation earned, how far it was taken and how far earns all its
points, and every loss of safety. It is shown when a run ends, by the Scoring button of each run on the leaderboards and
profiles, and in a replay, where it also opens once when the replay has played to its end. It is drawn from the result kept
with the run, so an earlier run shows what it was charged for under the rules it was made under.

The head behind the Compete page turns to the approach that is picked (`src/compete/turn.js`).
`data/turn.jpg` holds the frames, rendered from the atlas with each approach's bone taken out.

The pterional zones follow the textbook outline in `tools/pterional.py`; the zones of the others are worked out in
`tools/build_compete.py`, which also says how much each is worth and how each structure is graded.
The points for harm are in `src/compete/score.js`. Each operation has its own number in `RULES` there: raise it when anything about that operation changes, so
every run records the rules it was scored under; a change to the harm that they all share raises them
all. An operation's board lists the runs made under its `BOARD_FROM` and every rule since. When a
change is small enough that old scores can stand beside new ones (the refitted brain was such a
change), leave `BOARD_FROM` alone. Otherwise raise it to `RULES` as well, which starts that board
empty: the runs made under earlier rules stay in the database but are no longer listed.

Finished runs go to the score service in `server/` (see `server/README.md`). Until its address is
in `src/config.js`, each browser keeps its own.

## Views and feedback

The score service also counts how many times the site is opened each day (`src/views.js`). The day's total is all that is
kept: no cookies, no addresses, nothing about visitors, so the same person twice counts as two. Reloads and copies of the
site on localhost do not count.

Anyone can write to the owner with Send feedback, without an account (`src/feedback.js`): it is at the foot of the entry page
and, where there is room (`#btn-feedback` in `src/compete/style.css`), in the bar under the head in Train and at the end of
the Compete lobby. A message is kept with the date, where it was sent from, the kind of browser, and an email address if one
is given. If it cannot be sent, the form says so and keeps what was typed.

Only the owner can read either, signed in, on My Account (`src/compete/owner.js`). Limits and setting up:
`server/README.md`. What visitors are told about it: `privacy.html`.

## Layout

    index.html, src/     the viewer (three.js, no build step); src/carve.js holds the cuts,
                         src/bonegrid.js works out which bone is cut free, src/log.js is the tool log,
                         src/bipolar.js and src/vesseltree.js close vessels
    src/compete/         the entry page's second half: lobby, run, scoring, replay, agent's interface
    src/config.js        the address of the score service
    src/views.js, src/feedback.js  counting views, and the feedback form
    compete/agents.md    the manual an agent is given
    server/              the score service and how to set it up
    vendor/              three.js 0.160 (MIT)
    data/                atlas.bin + atlas.json + orbits.json, generated
    source-meshes/       BodyParts3D .obj files the data is built from (not in the repository)
    tools/build_data.py  rebuilds the atlas in data/ from source-meshes/
    tools/facial.py, tools/labyrinth.py  the internal acoustic canal, CN VII and VIII, and the
                         inner ear (tools/labyrinth.obj), for build_data.py
    tools/build_deep.py  moves the deep structures of the brain to where MRI has them
    tools/build_stem.py  gives the pons and medulla the shape they have on MRI, and sets out the cisterns about
                         them: the PCA, the tentorial edge, the trochlear nerve
    tools/build_brain.py  refits the brain and ventricles in data/ so the parts meet
    tools/courses.py     leads the cerebral arteries through the fissures and sulci, for build_brain.py
    tools/build_vessels.py  keeps the vessels on the brain's surface under the dura, and the dura's own on it
    tools/orbital_nerves.py  leads CN III, IV and VI through the superior orbital fissure, for build_layers.py
    tools/build_layers.py  brings the vessels out of the brain onto its surface, and raises the dura over the sinuses,
                         and covers the cavernous sinuses and Meckel's caves
    tools/build_pia.py   lays the pia mater on the brain
    tools/build_diaphragm.py  roofs the sella with the diaphragma sellae
    tools/build_sinuses.py  hollows the air sinuses (tools/sinuses.obj, fitted from CT scans) out of the skull
    tools/build_caudate.py  splits each caudate nucleus into head and body, and tail
    tools/build_under.py  brings the brain and its vessels back under the dura at the sphenoid ridge and
                         above the petrous bone, where they came through it
    tools/build_surface.py  brings the last of the surface vessels out of the cortex, and makes them round
    tools/build_plexus.py  ends the choroid plexus of the temporal horns 5 cm behind the temporal pole
    tools/build_choroidal.py  leads the anterior choroidal artery and the inferior choroid vein through the
                         choroidal fissure, after open 7-tesla angiograms
    tools/build_seams.py  lays the pia that was missing where parts of the brain touch across a fissure: the lobes against
                         the brainstem and cerebellum, and white matter that lies bare in the Sylvian fissure
    tools/build_sella.py  lays the dura of the sella and the dorsum on the bone, and seats the pituitary in it
    tools/build_optic.py  makes the optic nerves, chiasm and tracts one body, still in its six named parts
    tools/scan_fit.py    measures the brain against MRI scans, and makes tools/scan_fit.npz, which
                         build_deep.py and build_brain.py use, and tools/stem_fit.npz, for build_stem.py
    tools/build_orbits.py  works out data/orbits.json from the atlas
    tools/build_compete.py  works out data/compete/, the zones each operation is scored on
    tools/build_openings.py  the lobby's picture of each operation: the bone at the end of a real run (the
                         temporal lobectomy's was made by hand from a session in Training, see there)

Rebuild the data after changing grouping, names or which meshes are included.
The tools need numpy, scipy, pyfqmr and manifold3d (`pip install numpy scipy pyfqmr manifold3d`), and the whole build takes
some minutes. Run it in this order:

    python3 tools/build_data.py source-meshes data
    python3 tools/build_deep.py data
    python3 tools/build_stem.py data
    python3 tools/build_brain.py source-meshes data
    python3 tools/build_vessels.py data
    python3 tools/build_orbits.py data
    python3 tools/build_compete.py
    python3 tools/build_layers.py data
    python3 tools/build_pia.py data
    python3 tools/build_diaphragm.py data
    python3 tools/build_sinuses.py data
    python3 tools/build_caudate.py data
    python3 tools/build_under.py data
    python3 tools/build_surface.py data
    python3 tools/build_plexus.py data
    python3 tools/build_choroidal.py data
    python3 tools/build_seams.py data
    python3 tools/build_sella.py data
    python3 tools/build_optic.py data
    python3 tools/build_compete.py temporal-lobectomy

`build_deep.py`, `build_stem.py`, `build_layers.py`, `build_diaphragm.py`, `build_sinuses.py`, `build_caudate.py`, `build_under.py`, `build_surface.py`, `build_plexus.py`, `build_choroidal.py`, `build_seams.py`, `build_sella.py` and `build_optic.py` run once only, on a freshly built atlas. The zones have to be worked out before
`build_layers.py`, because it presses grooves into the brain that the zone of the sphenoid ridge would follow. The temporal lobectomy's are
worked out again at the end, from the finished brain.

The zone of the sphenoid ridge reaches as far as the frontal and temporal cortex is near, so it follows changes to the
brain too. The files in `data/compete/` are from before the medial temporal pole had cortex (2026-12-21): worked out
anew, that zone is 16% larger. They were kept, since no bone had changed and the boards' scores hang on them. After a
rebuild that leaves the bone alone, put them back with `git checkout data/compete`
(but not the temporal lobectomy's, which follow the brain).

## Rendering and performance checks

`src/tissue.js` shares one 32 KiB surface-detail volume across the anatomy. Bone stays matte; brain and vessels have a thin clearcoat. Detail fades below pixel size and changes shading only. The existing clipping, selection and tool geometry remain in use.

`src/lighting.js` prefilters a compact HDR environment once. The light is kept flat, so that no region is dim from any side: most of it is ambient or travels with the camera, like a microscope's. The patient-fixed key casts the shadows and is weak, so they only model the surface; its strength sets how dark they get. The walls of cut bone and brain are lit by their own shaders (`light` in `src/carve.js`), kept in step by hand. Tissue colors and finishes are display approximations, not calibrated clinical measurements.

Run `node tools/test-loading.mjs`, `node tools/check-grid.mjs`, `node tools/check-dura.mjs`, and `node tools/check-shaders.mjs` for CPU regression checks. Shader composition checks do not replace browser GPU and visual checks.

Section uses one clipping plane per surface in both modes, keeping the shader programs reusable. With Section off, that plane sits below the entire atlas. Its cut-face and stencil programs are prepared during loading, on the same framebuffer used for display. For first-use timings, serve the checkout and open `tools/profile-section.html`; it measures toggling, drawing and GPU completion separately. Browser and driver shader caches can persist across reloads.

`python3 tools/build-preview.py --output /tmp/pterion-preview.html` bundles the checkout as a single offline HTML file, with local scores and no accounts or telemetry. Keep this generated preview out of source control.

## Publishing

The site is served by GitHub Pages from the `main` branch of this repository; pushing to `main`
updates the live link within a minute or two. Open copies of the page offer a reload when they
notice the change.

## Anatomy data and licence

Pterion's own code is open source under the MIT licence; the anatomy data has its own terms.
See `LICENSE.md` for the full notice.

Meshes are from BodyParts3D / Anatomography 4.3, (c) The Database Center for Life Science,
licensed CC BY-SA 2.1 Japan (https://creativecommons.org/licenses/by-sa/2.1/jp/). Keep this
attribution, and share any redistributed derivative under the same licence.

The inner ear (`tools/labyrinth.obj`) is made from two CC BY 4.0 datasets: the University of
Wuerzburg's "Human Inner Ear Anatomy: Labeled Volume CT Data of Inner Ear Fluid Space and
Anatomical Landmarks", specimen 1 (https://doi.org/10.5281/zenodo.8277159), for its shape, and
the OpenEar library, specimen ZETA (Sieber et al., Sci Data 2019;6:41,
https://doi.org/10.5281/zenodo.1473724), for where it sits and for the course of the facial
nerve beside it.

The air sinuses (`tools/sinuses.obj`) are made from two CC BY 4.0 datasets of CT scans: MUG500+ (Li et al., Data in
Brief 2021;39:107524, https://doi.org/10.6084/m9.figshare.9616319), skulls A0033 and A0034, and NasalSeg (Zhang et al.,
Scientific Data 2024;11:1329, https://doi.org/10.5281/zenodo.13893419), scan P126.

The courses of the anterior choroidal artery and the inferior choroid vein were drawn after the 7-tesla angiograms and
vein scans of three people in StudyForrest (OpenNeuro ds000113, https://openneuro.org/datasets/ds000113). None of their
data is in here.

Things to know about the data:

- The brain is checked against, and partly fitted to, ten T1-weighted MRI scans without contrast (MPRAGE, 0.6 to
  0.8 mm) of healthy adults, from OpenNeuro (CC0; see `LICENSE.md`), with their FreeSurfer segmentations.
  `python3 tools/scan_fit.py score data scans` downloads the scans and prints how each structure compares. In
  the dataset the thalamus and the lateral ventricles lay about 7 mm too low, the caudate was 1.7 times too large,
  the hippocampus half its size, and there was no nucleus accumbens, claustrum or cerebellar white matter.
  `build_deep.py` moves the deep structures, with the vessels among them, by one smooth movement that is nil at the bone,
  the dura but for the falx, the circle of Willis, the brainstem, the cerebellum and the brain's outer surface.
  `build_brain.py` does the rest (`by_scans`): the size of the hippocampus and amygdala, the new nuclei, the temporal
  horn as a slit, a ribbon of cortex as thick as measured in each gyrus (1.9 to 2.8 mm, times 1.08 for this large
  head), and the arbor vitae, whose branches come from one of the scans.
- Still off against the scans: the thalamus is about 4 mm low, the caudate and the third ventricle are large, the
  white matter of the cerebellum sits about 5 mm low, the cerebellum about 30% under its volume
  (it fills the fossa this skull has), the lingual gyri are small and the postcentral gyri large. The sulci are the
  dataset's, and some of them are closed.
- In the dataset the pons was a block with a flat top that stood out like a shelf from under the midbrain, a third too
  wide, and with the medulla, the basilar artery and the veins on it lay up to 4 mm in front of the clival dura, in the
  bone. `build_stem.py` gives it, from the interpeduncular fossa to the medulla, the outline of the average of the ten
  scans, far enough behind the dura for the basilar artery, and puts the floor of the fourth ventricle where the scans
  have it. The ventricle has the size it has in the scans behind that floor, a sloping channel up to the aqueduct, and
  the superior medullary velum over the channel. The vessels, veins and nerve roots on the brainstem's surface go with
  it: each is moved by its middle and its wall is made anew (`Tube` in `courses.py`). The upper midbrain and the lower
  medulla are the dataset's.
- The dataset has two P2 segments side by side. Here they are one, midway between them, and the branches of both come
  off it. Its thalamogeniculate artery started as wide as they were, from P1; it is now a perforator of P2,
  0.36 mm wide. In cadavers it is 0.35 mm on average, usually one of several, and from P2 in four of five
  (Milisavljevic et al., Neurosurgery 1991;28:523-530). Only one is drawn. The basal vein was 3.2 mm wide in the
  same cistern and is now 2.0, and the two tentorial arteries of the carotid are at most 0.6 (0.9 and 0.8 before).
- The free edge of the dataset's tentorium went down into the side of the pons, below the trigeminal nerve. It now runs
  beside the midbrain and upper pons and forward over Meckel's cave to the cavernous sinus, with P2 above it and the
  superior cerebellar artery below. The trochlear nerve goes round the brainstem at the pontomesencephalic sulcus and
  along the edge, just under it, between the two arteries, and through it into the wall of the cavernous sinus. It is
  0.8 mm wide in the cistern (0.74 measured in cadavers). The course is drawn from descriptions, not from a scan: the
  nerve does not show on these.
- The dataset models most vessels on the right only. Left-sided vessels here are mirror images
  of the right, so normal left-right asymmetries (for example transverse sinus dominance) are absent.
- It contains two overlapping generations of the cerebral arteries. `build_data.py` keeps one
  copy of each and drops meshes that retrace a vessel already kept.
- Group assignment (Circle of Willis, MCA, PCA and so on) is done by name in `build_data.py`.
- Brain, ventricles and nerves are modelled on both sides in the dataset and are not mirrored.
  The left half of the tentorium is a mirror of the right; the dataset has no left half.
- The dura is three pieces: the lining of the cranial vault, the falx and the tentorium. The
  dataset has no arachnoid or pia, and no skull-base dura; `build_pia.py` works the pia out from the finished
  brain, 0.3 mm thick so that it can be seen (in life it is well under 0.1 mm). There is still no arachnoid, and no dura below the foramen
  magnum, so the cord and medulla at C1 are bare to the tools.
- In the dataset the brain's parts do not meet: on a cut there were gaps between cortex and
  white matter, between the white matter and the internal capsule, and between the capsule and
  the caudate. The pericallosal arteries ran through the cingulate gyri, and the internal
  cerebral veins through the thalami. `build_brain.py` refits every part of the brain and
  ventricles on a 0.5 mm grid. Where two parts overlap, the more specific one keeps the overlap
  (deep nuclei over the commissures over cortex over white matter); parts of equal standing,
  such as the caudate and the lateral ventricle, split it down the middle. Each gap
  is then filled from whichever side is nearer, up to a width set for each pair of tissues in
  `RULES`: up to 9 mm where cortex faces white matter, for example (filled with white matter),
  and 10 mm between the capsule and a nucleus. Sulci and cisterns stay open. Vessels of the
  circle of Willis, the ACA, PCA and vertebrobasilar trees and the
  deep veins are cut out of the brain where they lie within 3 mm of its surface, and the middle cerebral artery
  wherever it runs in a fissure or a sulcus. Its branches on the convexity, the cortical veins, the small veins on
  the brainstem, the nerves, the falx and the tentorium act as walls the growth stops at. The labels are then smoothed (`smooth_labels`): each voxel goes
  to the part most present within about 0.75 mm of it, which takes away single-voxel pits,
  bumps and ragged edges but keeps shapes of a millimetre and more; vessel channels stay
  open, and a thin part that would lose much of itself (the aqueduct) is left as it was.
  Neighbouring parts then share one surface, so they meet exactly on a cut. The result was checked by eye
  against the MNI ICBM152 2009c template, registered onto this head. The dataset's gyri include
  their own white matter; what lies deeper than the cortical ribbon is given to the cerebral white matter.
- In the dataset the trunks of the middle cerebral artery ate into the temporal operculum, and its temporal,
  temporo-occipital and parietal branches ran through white matter, up to 8 mm from the nearest sulcus.
  `tools/courses.py`, which `build_brain.py` calls, gives every stretch of a cerebral artery that lies in the brain a new
  course through subarachnoid space: over the insula, between the opercula, along the sulci. It is the cheapest way
  through the volume between the two ends of the stretch, at most 13 mm or so from the old one, where brain, dura and
  other arteries cost most. Arteries that do not hang together are kept apart, so that the bipolar's tree stays true. Calibres, branches and joins are kept. The long thin triangles of the dataset's tubes are tidied first (`tidy`),
  or they would flip where a tube bends. The orbitofrontal artery loses a loop over the insula,
  about a third of its length. The fissure is opened by half a millimetre round each artery, and cortex is
  laid between that space and the white matter (`lined`), as well as on the temporal pole and the limen, where the
  dataset had bare white matter facing the fissure. Perforating arteries stay in the brain, no wider there than 0.6 mm.
- The ventricles are drawn as see-through light blue casts of the fluid in them (`glass` in
  `TISSUE`, `src/main.js`). The choroid plexus shows inside them, and a cut through one has no
  fill: it opens into the ventricle, onto the caudate, thalamus, septum and fornix that wall it,
  seen through the tint. `build_brain.py` makes each ventricle one closed body. The space that
  the plexus and the vessels on the ventricle walls leave becomes ventricle (`VENTRICULAR`), and
  no vessel is cut out of a ventricle. No surface is drawn where one ventricle meets another, so
  the lateral ventricles open into the third through the interventricular foramina, and the
  third into the aqueduct and the fourth.
- The dataset's cortical arteries and veins come through its dura in many places, by up to a few
  millimetres. `build_vessels.py` moves them in until they lie just under it. The dura differs between
  the sides, so a vessel that has to move differently on the left is a part of its own there
  rather than a mirror image. The meningeal arteries wandered in and out of the dura too. Each is laid
  along its outer face, a cross-section at a time so that the tube stays round, and so is the
  sphenoparietal sinus. The other sinuses stay in the dura. A vessel is moved once and marked
  `fitted` in `atlas.json`, so the script can be run again.
- The same vessels also ran through the gyri: more than half of each vein of Trolard lay inside the brain.
  `build_layers.py` lifts what goes into the cortex and comes out again onto the surface, by at most 6 mm,
  and where there is no room under the dura it presses a groove in the brain, at most 3 mm deep. Perforating
  arteries, the vessels of the brainstem and arteries that go into the brain and end there are left as they were.
- That still left short stretches in the cortex, and arteries flat as a ribbon or pinched to a thread, since `courses.py`
  makes an artery thin where it runs in the brain and those brought out later stayed thin. `build_surface.py` lifts
  these stretches or leads them another way over the surface, makes the vessels anew as round tubes, and lets thin
  cortex over them give way, by at most about 2 mm. What is left inside the cortex is a few millimetres at a time, most
  of it deep in the Sylvian fissure, and the deep middle cerebral veins, which run in the depth of it.
- The great venous sinuses came through the outside of the dura here and there. `build_layers.py` raises the
  dura's outer face over them and stores how far each point of it lies over a sinus (`tint`), which the viewer
  draws as the band. The sinuses themselves are unchanged.
- In the dataset the oculomotor nerve went through the optic strut and came out beside the optic nerve, as if by the
  optic canal; the trochlear nerve ran under and through the optic nerve; and the abducens nerve through the wall of
  the carotid. `tools/orbital_nerves.py` leads them, and the nasociliary nerve, through the superior orbital fissure in the
  order given by Lieber and Fernandez-Miranda (J Neurol Surg B 2020;81:319-332): the oculomotor nerve below the
  anterior clinoid process and just lateral to the optic strut, where it divides, and the trochlear nerve above, crossing
  over the optic nerve to the superior oblique. `build_layers.py` runs it.
- The dataset's skull is solid where its air sinuses should be, but for a small hollow in front in each maxilla.
  `build_sinuses.py` hollows out the frontal, sphenoid and maxillary sinuses and the ethmoid cells, each in the shape it
  has on a CT scan of another person, whose skull was laid on this one and bent to fit it.
  They hold, in ml, with the medians of 154 patients in brackets (right and left added up; Dhakal et al., J Nepal
  Med Assoc 2024;63:33-36): frontal 5.3 together (median 5.3), sphenoid 8.8 together (8.4), maxillary 10.3 right and
  9.8 left (medians 13.8 and 14.6; a quarter of people have less than about 10 to 11). Every sinus stays under a
  wall of bone, so the skull's outer surface, canals and foramina are as they were, but for the maxillary sinuses,
  which run into the hollow that was there. The nerves and vessels in the bone keep about 0.6 mm of it to the air;
  the middle superior alveolar nerve, which crossed the solid maxilla, is led in the sinus's side wall, where it
  lies in the body. Not from a scan: the walls are thicker than life (the lamina papyracea and the ethmoid septa
  would be too thin for the bone tools' 0.8 mm grid), which leaves the ethmoid cells small (5.3 ml in all, 9 cells
  on the right and 7 on the left), and the sinuses are closed, without their ostia, but for the maxillary. There is
  no mucosa. `python3 tools/build_sinuses.py make data mug500 nasalseg` makes the shapes again, from an atlas that
  has not had this step (numpy, scipy, scikit-image, SimpleITK, manifold3d).
- The dataset has no diaphragma sellae: its pituitary lay open to the cistern. `build_diaphragm.py` stretches a sheet
  of dura 0.5 mm thick from the tuberculum sellae to the dorsum sellae and between the roofs of the cavernous sinuses.
  Its rim is where this skull has those places, some 12 mm from front to back and 23 across (in 100 cadavers 11.7
  and 15.8 on average, the widest 24.6: Yohannan et al., Anat Res Int 2015;618042). It is all but flat, as most are.
  The opening for the infundibulum is 4.75 by 5.26 mm, the mean of 153 cadavers (Ahmadi et al., Interdisciplinary
  Neurosurgery 2022); other series have means of 6 to 11 mm, and it varies a great deal. The dataset's gland stood
  higher than the rim, and its top is pressed down by up to 1.5 mm. The two intercavernous sinuses now run just under
  the front and back edge and show through as a band. None of this comes from a scan.
- The dataset's optic nerves, chiasm halves and tracts were six pieces that did not meet, with a gap down the middle of the
  chiasm. `build_optic.py` joins them into one smooth body and divides that again along shared cuts. Their courses are
  the dataset's. The chiasm is 15.6 mm wide at its waist (13.6 on average on MRI, range 11.1 to 16.9: Mncube and Goodier
  2019, PMC6851876), 7.6 from front to back at the middle, and some 5 thick.
- The dataset's dura hung across the sella as a V, 2 mm thick, over a flat floor of bone: bone of the floor and the
  dorsum came up inside it, the posterior clinoid processes stood through it, and the gland came out through it in front,
  behind and below. `build_sella.py` lays its outer face on the bone, and makes it 0.5 mm thick in the sella (in life the
  floor's is about 0.17 mm: 13 cadavers, Acta Neurochir 2005, doi 10.1007/s00701-005-0513-7), but for the rim, where the
  diaphragma is let in and the intercavernous sinuses run. The gland is pressed in by up to 2.1 mm, to 12.3 mm wide, 8.0
  from front to back and 6.1 high.
- The dataset has no dura over the cavernous sinuses, and nearly half of each lay inside the parahippocampal and
  inferior temporal gyri. `build_layers.py` lays a leaf of dura 0.9 mm thick over each sinus together with the nerves
  in its wall (CN III, IV, V1, V2 and VI; `HELD`), forward to the superior orbital fissure and the foramen rotundum.
  Behind the sinus it goes on over the trigeminal root and V3 as Meckel's cave, which is open to the back on the ridge
  of the petrous bone (`MOUTH`). It is let into the vault's dura (`Dural wall of … cavernous sinus and Meckel's cave`),
  and the temporal lobe is pressed back until it is clear of it.
- A few meshes are mislabelled in the dataset (for example a right glossopharyngeal nerve
  named "left"). `build_data.py` renames them (`CNS_RENAME_BY_ID`) and drops the older of any
  duplicated structure (`CNS_DROP`).
- The dataset has no hypoglossal canal: its occipital bone is solid there, and its hypoglossal
  nerve leaves the skull through the jugular foramen with IX, X and XI. `build_data.py` bores a
  canal 4.8 mm across through the condylar part of the occipital bone on each side (`CANALS`,
  `drill`) and leads each nerve through its own (`HYPOGLOSSAL`, `reroute_hypoglossal`): the
  rootlets are leaned over to gather at the inner opening, and a new stretch of trunk runs
  through the canal and down to rejoin the original mesh about 1.3 cm below the skull base. The
  canal follows published measurements of dry skulls and CT, scaled to this skull, whose
  foramen magnum is large (40 by 35 mm): it runs forward and outward at about 35 degrees to
  the midline, from the wall of the foramen magnum above the middle third of the condyle to the
  front of the bone above the condyle's front third, about 4 mm medial to the jugular foramen,
  with some 9 mm of bone along its length. It is a fit to this skull, not a copy of one scan.
- The dataset's internal acoustic canal is a dimple about 4 mm deep. Its vestibulocochlear
  nerve ran on through solid petrous bone below it, and its facial nerve never entered the bone:
  it looped under the petrous ridge, past the jugular foramen, and down beside the styloid.
  `tools/facial.py` puts this right. It bores the canal on as a blind tube 4.4 mm across, about
  9 mm from the porus to a closed fundus, running laterally and 15 degrees forward, and bores a
  short stylomastoid foramen into the cleft behind the base of the styloid (`CANALS`, with
  `drill(..., blind=True)`). Both nerves are cut where they leave the brainstem and led on
  (`NERVES`, `reroute`). CN VIII crosses the angle and runs along the back and lower half of the
  canal, ending at the fundus. CN VII runs along its front and upper half, then through the bone
  as it does in the facial canal: the labyrinthine segment, the geniculate ganglion and first
  genu, the tympanic segment, the second genu and the mastoid segment. It leaves through the
  stylomastoid foramen and rejoins the original mesh about 6 mm below it, on its way to the
  parotid. Beyond the fundus it follows the facial nerve of a segmented temporal bone (OpenEar,
  below), set against the labyrinth: over the cochlea, under the lateral semicircular canal and
  over the oval window. The facial canal itself is not bored, so inside the bone the nerve shows
  only once the bone over it is drilled away or the skull is made see-through.
- The dataset has no inner ear. `tools/labyrinth.py` adds one: the fluid space of the cochlea,
  the vestibule and the semicircular canals from a micro-CT of a real right temporal bone, as
  three parts in the CN VIII group, hollowed out of each temporal bone (the left is the right
  mirrored). It is turned so that its canals lie at the mean orientations measured in 44
  labyrinths (Della Santina et al., JARO 2005), within 4 degrees each, placed by their measured
  positions relative to the external acoustic meatus, then moved 4.6 mm so that a second
  specimen's internal acoustic canal meets this skull's fundus. Checked afterwards, without
  being fitted to: it lies wholly inside the bone under at least 0.5 mm of it, and the second
  specimen's ear canal and facial nerve land within about 1 to 2 mm of this skull's meatus and
  stylomastoid foramen. The fitted mesh is kept as `tools/labyrinth.obj`; `python3
  tools/labyrinth.py 1.hdf5 openear-folder` makes it again (numpy, scipy, h5py, pyfqmr).
- The dataset's dura and brain overlap in places. `build_data.py` pulls cortex that would poke
  through the dura back inside it (`tuck_under_dura`, at most about 5 mm). The dura also runs
  through thick bone in a few spots (the sphenoid wing), where it shows in a craniotomy before
  the bone is fully cut.
- The medulla runs about 1.5 cm below the foramen magnum; switch the Cervical spine on to see
  it continue as the cord.

For study only. Not for clinical use.
