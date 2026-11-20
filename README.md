# video-editor (Karni Video Editor)

## מה הפרויקט
עורך רילסים מקומי בדפדפן. מקבל סרטון, מהדק שתיקות, משפר אודיו, מתמלל עברית ומדפיס כתוביות, ומייצא קובצי וידאו.

## למי זה
יוצר יחיד (קרני) שעורך ריליז ופוסטים. יש גם חבילת הפצה לעותקים נוספים (macOS ו-Windows).

## איך מריצים
צריך Python 3.12.

```bash
python3.12 -m venv .venv
.venv/bin/pip install -r requirements.txt
./launch.command                  # מרים את השרת ופותח http://127.0.0.1:7867
# או ישירות:
.venv/bin/python app.py
```

- בפעם הראשונה צריך מודל תמלול בעברית (ivrit.ai) בתיקיית `models/`.
- משתני סביבה אופציונליים: ראו `.env.example`.
- בניית התקנה ל-macOS: `installer/build-mac.sh <python-runtime>` (רק כשצריך).

## איפה זה חי
כלי מקומי על `http://127.0.0.1:7867`. אין אתר מפורסם.

## איפה המדיה
מודלים (כ-4GB), קובץ ההתקנה `.pkg` (כ-3GB) וסביבות Python יושבים רק על המחשב ולא ב-Git. הפירוט והגיבוי ב-[docs/MEDIA.md](docs/MEDIA.md).
