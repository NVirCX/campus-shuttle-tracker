# Loop — VIT Campus Shuttle Tracker

Task 2 project for the VIT Stellar Web & Tech recruitment round.

Loop has two roles. An approved bus operator can publish the phone's real GPS position while it is on a bus. Students can see live bus positions on Google Maps and request a road route from the closest bus to their phone. Student location is never written to Firebase or shown to other students; it is sent to Google Maps to calculate that route. The road route is a suggested driving route and may differ from the shuttle's fixed campus loop.

## Features

- Google sign-in with Firebase Authentication; the app admits verified `@vitstudent.ac.in` accounts.
- Passenger location from the browser Geolocation API.
- Bus operator and student views, with operator access approved by a project administrator.
- Bus location sharing from an approved operator's phone, written to Firebase Realtime Database under that user's Firebase UID.
- Live bus markers and a Google road route with a road-based ETA for the nearest bus.
- Route requests are limited to the nearest bus and refreshed only after a meaningful move, with a two-minute minimum between requests.
- Responsive desktop and mobile layout.
- Realtime Database rules let verified VIT students read bus positions while only approved operators can write their own record.
- Student GPS remains on that student's device and is never published.

## Demonstration and data status

### Short end-to-end demonstration

This project uses two phones or browser sessions:

1. On the operator phone, choose **Bus operator**, sign in with an approved VIT student Google account, and turn on **Share this phone's live location**. Allow location access and keep the page open while moving.
2. On the student phone, choose **Student**, sign in with a VIT student Google account, and tap the map-pin button. Allow location access.
3. The student view listens for the operator's current bus record, places the bus and student on the map, then requests a road route and ETA for the closest bus.
4. Turn off sharing on the operator phone. Its bus record is removed and the student view stops showing that bus after the next database update.

### Live, mock, simulated, and incomplete behavior

- **Live inputs:** Bus coordinates come from the approved operator phone's browser GPS and are written to Firebase Realtime Database. Student coordinates are read locally by the browser and sent to Google for route calculation; they are not written to Firebase.
- **Mock data:** No sample bus locations or seeded demo buses are included. Until an operator phone shares a current GPS fix, the student view will report that no bus is sharing.
- **Simulated behavior:** No bus movement, GPS feed, traffic, or ETA is simulated. The project currently has no physical vehicle tracker; an operator phone acts as the GPS device.
- **Incomplete verification:** The Maps and Routes integration needs successful live verification after the latest app deployment. The last browser capture reported a Maps initialization error and a request blocked by the browser. The local Maps loader now uses Google's callback-based initialization, but the live Hosting page still needs to be redeployed and checked in a browser that allows Maps requests.

## Technology

HTML, CSS, JavaScript modules, Firebase Authentication, Firebase Realtime Database, Google Maps JavaScript API, and the Google Routes library.

## Firebase setup

1. In Firebase Console, open **Build → Realtime Database** and create a database. Copy its database URL.
2. Add that URL as `databaseURL` in `config.js`. The file is ignored by Git. Use `config.example.js` as a template for a fresh checkout.
3. In **Realtime Database → Rules**, paste the contents of `database.rules.json` and publish them. These rules let verified VIT accounts read bus data, but only approved operators can write their own bus record.
4. In **Authentication → Sign-in method**, enable **Google**. Add the app's HTTPS domain and `localhost` to **Authorized domains** as applicable.
5. To approve a bus operator, have them sign in once so Firebase creates their account. In **Authentication → Users**, copy their UID. In **Realtime Database → Data**, add `operators` → `{that UID}` → boolean `true`. Do this only for designated operator accounts. Students can sign in without this entry.

## Google Maps Demo Key

The project uses Google's no-billing Demo Key for prototyping. Generate one with an eligible personal Google account at [Get a Maps Demo Key](https://developers.google.com/maps/demo-key), then paste it into `config.js`:

```js
export const googleMapsDemoKey = "YOUR_DEMO_KEY";
```

The Demo Key supports Maps JavaScript and Compute Routes for testing without billing information. It has daily limits; requests pause after the limit until the next day. It is intended for prototyping, not production. Student coordinates are sent to Google when a road route is requested. No student coordinates are written to Firebase.

## Run locally

From this directory, start a static server:

```powershell
py -m http.server 8000
```

Open `http://localhost:8000`. Select **Bus operator** on the bus phone, sign in with an approved operator account, and turn on **Share this phone's live location**. On the student phone, select **Student**, sign in with a VIT account, and tap the map pin button. The app requests one Google road route for the closest bus, and refreshes it only after the bus or student has moved enough and at least two minutes have passed. A student can never publish a bus record, even by calling the database directly; Firebase rules enforce this. The student's location is sent to Google for routing but is never written to Firebase.

Phone GPS requires the page to be served from a secure context such as HTTPS. For two phones, deploy to Firebase Hosting rather than opening `localhost` on the second phone. Keep the bus page open and allow location access while it shares.

## Firebase Hosting

1. Install the Firebase CLI and sign in with `firebase login`.
2. Create/enable a Hosting site for the `shuttlet` Firebase project in Firebase Console. Current Firebase projects may not have a Hosting site created automatically.
3. From this directory, deploy the static site and Realtime Database rules:

   ```powershell
   firebase deploy --project shuttlet --only hosting,database
   ```

4. Add the deployed `*.web.app` domain to Firebase Authentication's authorized domains. The local `config.js` is included in the Hosting upload because the web app needs it at runtime; it remains ignored by Git.

Firebase Hosting serves static assets over HTTPS, which is needed for phone geolocation. See the [Firebase Hosting setup guide](https://firebase.google.com/docs/hosting/quickstart) and [Firebase CLI deployment guide](https://firebase.google.com/docs/cli).

## Live data format

The bus phone writes to `/buses/{firebase-user-uid}`:

```text
label          string
lat            number
lng            number
heading        number or null, degrees clockwise from north
speedKph       number or null
accuracyMeters number or null
timestamp      number, Unix time in milliseconds
```

The browser listens to `/buses` with a Firebase Realtime Database value listener. Locations older than 60 seconds are treated as offline. Turning the operator sharing switch off removes that phone's record; Firebase `onDisconnect` is also set to remove it if that phone disconnects unexpectedly. An operator UID must be listed with boolean `true` at `/operators/{uid}` before the database will accept its bus updates.

## Road route and ETA behavior

- The app asks Google Routes for a driving route from the nearest live bus to the student's current phone location. It draws that returned route on Google Maps and uses the route's traffic-unaware duration for the ETA.
- The suggested driving route may not match the shuttle's actual campus loop, and the car-based duration may differ from a bus's travel time. Live traffic is not requested.
- The Google Maps Demo Key has daily limits. Because all visitors use the same browser key, many students testing at once may reach the daily limit sooner; Google pauses requests without billing until the next day.
- Browser GPS works best while the bus page is open in the foreground. Mobile operating systems may pause location updates when the browser is backgrounded or the screen is locked.
- This is an admission-project prototype. Only accounts explicitly listed in `/operators` can publish bus GPS. Keep the number of approved operator accounts limited to designated test operators.
- The Google Maps Demo Key is used in the browser and is meant for prototyping only. Use Google's production setup and key restrictions before a public production launch.

## Current limitations

- The project is a recruitment-round prototype, not a production campus transport system.
- A phone browser must remain open for operator GPS sharing. Backgrounding or locking a phone can pause updates, and mobile location accuracy can vary.
- Bus operators must be approved manually in Firebase. There is no operator management screen.
- Google road routing is a driving estimate and can differ from the shuttle's actual fixed loop or bus travel time. Live traffic is not requested.
- Maps/Routes loading is not yet confirmed on the deployed site after the latest callback-loader change. A browser extension or privacy setting may block `maps.googleapis.com`; the Demo Key may also reach its daily limit.
- There is no real-time location feed from dedicated bus hardware, no route schedule, and no offline mode.
- Student coordinates are sent to Google when calculating a route. They are not stored in Firebase, but the browser must grant location permission for the feature to work.

## Credits

- Map and road routing: Google Maps JavaScript API and Routes library.
- Authentication and live database: Firebase.
- Typefaces: DM Sans and Manrope, served by Google Fonts.
