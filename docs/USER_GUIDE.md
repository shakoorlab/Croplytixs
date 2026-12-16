# PlotLytix user guide

PlotLytix measures canopy cover per plot from drone orthophotos of yam trials. This guide shows the normal flow for a member, then the tasks of a Model manager.

## Before you start

- You need an account. Ask the lab to add you. There is no sign-up page.
- For each flight, you need one orthophoto (GeoTIFF, RGB) and the plot grid as a shapefile (`.shp`, `.shx`, `.dbf`, `.prj`, or one `.zip`).
- The model works best at about 2.3 cm per pixel (12 m flight height).

## 1. Make a trial

1. Open **Field Trials** and click **New trial**.
2. Enter the name, crop, site and season.
3. If you have a field map (plot, genotype, rep), add it as a `.csv` table or a planting plan matrix. The app then fills genotype and rep for each plot.
4. Click **Create trial**.

## 2. Upload a flight

1. In the trial, click **Upload imagery**.
2. Enter the flight date and the capture settings.
3. Add the orthophoto and the shapefile.
4. Check the plot grid preview. The app shows overlaps and duplicate plot IDs.
5. Select the model. **Base v1** is the default. A Global version is the shared model.
6. Start the upload. Keep the tab open until the upload finishes.

The app then makes the map copies and runs the model. The flight status changes to **Complete** when the results are ready. A large orthophoto can take some minutes.

## 3. Read the results

Open the flight. The page shows the number of plots, the mean cover, the canopy area and the plots that need review. Click a row to see the plot in the field picture.

- **Run again** runs the flight again, for example with another model. Each run makes a new result version. Old versions stay.
- **Export CSV** gives one row per plot.
- **Day N since the trial's first flight** shows where the flight sits in the season.

## 4. Review plots

1. Open the **Review** tab. **Needs review** shows the plots that the model flagged.
2. Click **Open in Reviewer**.
3. For each plot, click **Accept** or **Reject**.
4. If the canopy outline is wrong, paint with the brush. **Add canopy** (key E) marks canopy. **Erase** (key X) removes canopy.
5. Click **Recompute** to apply your strokes. This makes a new result version.

Keys in the Reviewer: up and down arrows go to the previous and next plot. Hold the space bar to see the photo without the overlay.

A rejected plot is left out of the traits. A corrected plot keeps its brush strokes in every later run.

## 5. Traits

Open the **Traits** tab after at least one flight is complete. Growth curves need two or more flights.

- Day 0 is the trial's first flight. All days count from that date, not from planting.
- The curves use every plot except rejected plots.
- **Cover at** picks the day for the "Cover @ day N" column.
- **Export Traits CSV** gives one row per genotype and flight date, with the season traits.

## 6. Compare two models

Use this to see how a new model changes your results.

1. Open the flight and click **Run again** with the other model.
2. Open the **Compare** tab.
3. Select the flight, then version A and version B.
4. Read the summary and the plot table. The table puts the largest differences first.
5. Click a plot to see both canopy masks side by side. Use the left and right arrow keys to step through the plots.
6. Set the threshold to mark plots that differ by more than N points.

The comparison shows where two models differ. Look at the pictures to decide which model is right. Painted plots carry the same brush strokes in every run, so they differ little.

## 7. Share plots for the Global model

1. In the trial's **Flights** tab, click **Training labels**.
2. Select the flights.
3. To keep the labels yourself, click **Download labels**.
4. To share them, tick the box and click **Submit for Global**.

A Model manager reviews each submission. Your images and results stay in your account. The dialog shows the state: Pending, Approved, Denied or Revoked, with the reason when there is one. Plots already shared are not sent again.

## 8. Delete a trial or a flight

Use the delete action on the trial or the flight. The app removes its files and results. Plots already used in a Global version stay in that version.

## Model manager tasks

These pages are under **Models**. Only a Model manager sees **Training** and **Requests**.

### Requests

1. Open **Requests**. **Pending** shows new submissions.
2. Wait until a submission shows **Ready**. While it shows **Building**, you cannot approve it.
3. Click **Download** to check the images and masks.
4. Click **Approve**, or **Deny** with a reason. The member sees the reason.
5. To take an approved submission out of the next training run, click **Revoke** and give a reason.

### Train a new Global version

1. Open **Training**. The panel shows the plots the next run uses.
2. Add a note and click **Train**. Only one run can work at a time.
3. Wait for the run to finish. A run with a few hundred plots takes about 40 minutes.
4. Read the per-site table. It compares the new model (candidate) with the current Global (parent) and Base v1 on held-out test plots.
5. Click **Promote** to make it the next Global version, or **Reject**.

Every action first shows what it will change. Click the button in that dialog to do it.

How to read the check:

- **IoU** and **Dice**: how well the canopy outline matches the label. Higher is better.
- **Cover MAE**: the mean error in cover, in percentage points. Lower is better.
- **R²**: how well the model follows cover from plot to plot. It needs at least 5 test plots.
- A site counts in the check when it has at least 20 test plots with canopy. The check passes when the candidate's IoU is not more than 0.01 below the parent's at every counted site.
- With fewer test plots, the check says "not enough test plots yet". Promote still works, with a warning.

### Manage versions

Open **Registry**. Each Global version has a menu:

- **Make current**: use this version for new training runs. This is also how you roll back.
- **Archive**: remove it from the model list. Old results still open.
- **Delete version**: only when no result and no flight uses it.

**Reset Global to v1** (on **Training**) makes Global v1 current and archives the other versions. It deletes nothing.

Each Global card shows a comparison line. It compares the version with its parent on the same test plots. Compare models with this line, not with the score numbers of different cards, because each card's scores come from a different test.

## Limits

- Days count from the first flight. The app does not store a planting date yet.
- Global is for yam only.
- Each user has one account. Team accounts are not built yet.
