# Karni Video Editor · עורך רילסים

עורך רילסים מקומי בעברית. הוא יוצר כתוביות מתוך הדיבור, מנקה את הקול ומפריד אותו מהמוזיקה, ומייצא את הסרטון לאינסטגרם.
העורך פועל בדפדפן, אבל כל העיבוד נעשה על המחשב. הסרטונים לא עולים לשום מקום.

## התקנה במק (פעם אחת)

צריך מק עם שבב Apple (M1 ומעלה), חיבור לאינטרנט וכ־10GB פנויים.

1. לוחצים ⌘ + רווח, כותבים Terminal ולוחצים Enter.
2. מעתיקים את השורה הבאה, מדביקים אותה בחלון שנפתח ולוחצים Enter:

   ```bash
   curl -fsSL https://raw.githubusercontent.com/oroofarm-lang/video-editor/main/install.sh | bash
   ```

3. מחכים בסבלנות. בפעם הראשונה יורדים כ־4GB של כלים ומודלים, וזה לוקח 10 עד 20 דקות. לא סוגרים את החלון.
4. אם המק שואל אם לאפשר ל־Terminal גישה לשולחן העבודה, לוחצים "אישור". כך נוצר קיצור הדרך.
5. בסוף העורך נפתח לבד בדפדפן.

לא הצלחת? כתוב/כתבי לי 'קובץ' ואכין לך מדריך עם תמונות, צעד אחרי צעד

## פתיחה ביום־יום

לוחצים פעמיים על **Karni Editor** בשולחן העבודה. העורך נפתח בדפדפן.
אחרי שהדפדפן נפתח, אפשר לסגור את חלון הטרמינל.

## עדכונים

אין מה לעשות. בכל פתיחה העורך בודק אם יש גרסה חדשה ומתעדכן לבד.
הסרטונים, התבניות והפונטים נשמרים בעדכון. הם נמצאים בתיקייה
`~/Library/Application Support/Karni Video Editor`.

## למפתחים

- הקוד: `app.py` (שרת Flask), `media.py` (עיבוד), `static/` (הממשק).
- הכנת סביבה: `scripts/setup.sh`. הפעלה: `scripts/start.sh`. עדכון: `scripts/update.sh`.
- המודלים לא נמצאים בגיט. `setup.sh` מוריד אותם מהמקור:
  - [ivrit-ai/whisper-large-v3-turbo-ct2](https://huggingface.co/ivrit-ai/whisper-large-v3-turbo-ct2) (Apache 2.0)
  - [DeepFilterNet3](https://github.com/Rikorose/DeepFilterNet)
  - מודלי BS-Roformer ו־Mel-Band-Roformer דרך [audio-separator](https://github.com/nomadkaraoke/python-audio-separator)
- גרסה חדשה יוצאת רק דרך הפקודה `/ship` ב־Claude Code. היא בודקת קוד, ממשק, ניגון וייצוא לפני שהעדכון מגיע לקרני.
