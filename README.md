# Hydro Lab

**[Open Hydro Lab](https://marekbabala.github.io/hydro-lab/)** · [Elbow CFD](https://marekbabala.github.io/hydro-lab/#cfd?map=2) · [Water hammer](https://marekbabala.github.io/hydro-lab/#chamber?source=fixed) · [Well pump](https://marekbabala.github.io/hydro-lab/#chamber?source=well40)

Follow water through a ¾-inch copper line, an ion-exchange softener, three-stage reverse osmosis and a kitchen tap. Explore the flow inside a single 90° elbow, then compare what happens when a valve shuts quickly.

The lab is public and runs in your browser. No account, external scripts or backend required. Use **Share** to copy a link to a fresh experiment with the same controls. The link leaves out dye history, recorded frames and accumulated seal wear.

## Where does the water go in a bend?

1. Open [Spin at 5 gpm](https://marekbabala.github.io/hydro-lab/#cfd?map=2). The tube has a 0.785-inch bore and a 0.875-inch outside diameter. At 5 US gpm the mean speed is 3.31 ft/s (1.01 m/s). Water travels through the 1.5-diameter-radius bend in about 47 ms at that speed.
2. Follow the white ring from **Inlet** to **45°**, **Exit** and **After**. The circular section looks downstream. The arrows show sideways motion. Red and blue on the spin map mark opposite directions of rotation. Look for the core moving outward and a return flow near the walls. A rotating pair can occur even in laminar flow.
3. Select **Speed**. Find the peak on the graph, then compare it with the inlet reference. Move the pointer over the cross-section to probe the field. **Pressure** shows local differences relative to the center of that slice.
4. After **Snapshot ready**, choose **Replay** for slow playback. Drag the timeline to hold a frame. **Extend run** continues the calculation. The tracer speed control sets the motion of the colored particles independently. Switch dye colors during a filament injection to follow different parcels.
5. Compare [0.4 gpm](https://marekbabala.github.io/hydro-lab/#cfd?q=0.4&disturbance=0&map=2) with [9 gpm](https://marekbabala.github.io/hydro-lab/#cfd?q=9&map=2). Try 12 and 16 cells across the bore at the same flow. Compare the exit profile and pressure map along with the outlet flow imbalance. Use the download icon to export a section as CSV.

**3D solver** runs a regularized D3Q19 lattice Boltzmann calculation with a Smagorinsky model, a prescribed inlet flux, bounce-back walls and a reference-pressure outlet. It uses a local worker where available. The flow here is independent of the treatment system. **Use current system flow** copies the feed rate once. **Illustration** uses a prescribed flow field with adjustable synthetic eddies for teaching.

The grid is coarse and the wall is stair-stepped. At the default 12-cell setting, a 5 gpm run produced 5.014 gpm at the outlet, a 0.28% imbalance. Good flow balance alone cannot establish local accuracy. Changing resolution can move velocity peaks and change the pressure field. The solver leaves fine-scale turbulence and wall stress unresolved.

## Can the same chamber help one closure and worsen another?

Choose **Arrestor** and **Replay closure**. Orange dashes trace the unprotected valve and the blue line traces the protected valve. Both start from the same operating point. Move along the plot to inspect the pressure and piston, or export both traces as CSV.

These example peaks use fixed 55 psi supply, 4 gpm house demand, an open kitchen tap, 60 ft of copper, 30 psi precharge and a 60 mL arrestor.

| Closure time | Without arrestor | With arrestor |
| --- | ---: | ---: |
| [50 ms](https://marekbabala.github.io/hydro-lab/#chamber?source=fixed&closure=50) | 159.9 psi | 116.2 psi |
| [150 ms](https://marekbabala.github.io/hydro-lab/#chamber?source=fixed&closure=150) | 89.4 psi | 95.2 psi |

The chamber shifts the timing of the pressure waves. Try different volumes and watch the peak move. This one-dimensional model uses a linear valve flow ramp, 64 pipe cells, Darcy friction and adiabatic compression of the gas during each pulse. It omits piston friction, connector losses and cavity collapse. The traces stop at the vapor limit.

## How long do the example seals last?

- Choose **City** for a repeating 50–60 psi supply. Switch to **Well** to see a pressure tank and a pump cycling at 30/50 or 40/60 psi. The pump starts at the lower pressure and shuts off at the upper one. Flow settings include tank size and pump output.
- Open [Seal](https://marekbabala.github.io/hydro-lab/#seal). Compare 1,000 or 10,000 cycles, or run to failure. Both seals see the same sequence of supply pressures, with slow reopening and settling between closures. Replace the seals before comparing new settings.
- The example damage per closure is the fourth power of the positive surge divided by 100 psi, normalized by an assumed reference life. In symbols, `damage = (surge_psi / 100)^4 / reference_cycles`. At default city settings the example thresholds occur at 7,736 and 62,642 cycles. These values depend on a hypothetical wear law. Actual seal life requires material, geometry and test data.

## Follow a drop through the system

Select a color and **Inject dye**. Use the continuous option to switch colors in flight. Close the kitchen tap and follow the house branch. In [Softener](https://marekbabala.github.io/hydro-lab/#softener), switch between service and regeneration to see when the salt tank supplies brine. In [RO filters](https://marekbabala.github.io/hydro-lab/#ro), isolate the filter branch and change a cartridge.

The equipment view scales the plumbing and travel times for visibility. Dye tags water parcels. Real membrane rejection and molecular diffusion are outside this model. The RO branch assumes one-third recovery. The lab is for physics demonstrations and cannot establish safe pressures, component ratings or service intervals.

## Run it locally

GitHub Pages serves the root of the main branch. Save or clone this repository and open **index.html** in a modern browser. The page embeds the application code, styles and startup image, so it also works offline. A script-restricted preview can show only the initial image. Open the page in a browser for the interactive controls.
