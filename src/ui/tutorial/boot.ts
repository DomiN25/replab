// Muss als erstes App-Modul geladen werden (main.tsx): bereitet localStorage für den Übungsmodus vor bzw. spielt nach
// einem abgebrochenen Rundgang die Sicherung zurück – bevor andere Module (z. B. ui/games.ts) localStorage beim Import lesen.
import { prepareStorageOnBoot } from './sandbox';

prepareStorageOnBoot();
