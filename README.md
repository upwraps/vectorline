# Vectorline

A neon light-cycle arena game that runs in the browser. Pure HTML, CSS and JavaScript on a canvas: no build step, no dependencies.

## Play

Open `index.html` in a browser, or serve the folder:

```sh
python -m http.server 5173
```

then visit http://localhost:5173.

## Rules

- **Don't crash.** Walls and every trail are deadly, your own included. Two heads meeting kill both.
- **Ride trails for speed.** Staying close to a trail speeds you up (up to ×1.75) and fills your boost meter.
- **Boost.** With a full meter, press Space (or tap) for a short burst of extra speed.
- A crashed cycle's trail disappears, opening the arena back up.

## Modes

| Mode | Players | Win |
| --- | --- | --- |
| Duel | You vs 1 bot | First to 3 |
| Free-for-all | You vs 2–7 bots | First to 5 |
| Local 2 player | Two people, one keyboard | First to 3 |

Bots come in Easy, Medium and Hard.

## Controls

| Action | Solo | Local P1 | Local P2 |
| --- | --- | --- | --- |
| Steer | WASD or arrows, or swipe | WASD | Arrows |
| Boost | Space, or tap | Left Shift | Enter |
| Pause | Esc | Esc | Esc |

## License

MIT
