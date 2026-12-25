/**
 * Google Apps Script Web App — Free Unattended Reddit Drafts -> Google Docs
 *
 * Setup (takes ~2 minutes):
 * 1. Open your Google Doc (e.g. "Reddit Drafts - AI Social Pulse").
 * 2. Copy the Document ID from its URL:
 *    https://docs.google.com/document/d/<DOC_ID>/edit
 * 3. Go to Extensions -> Apps Script, paste this code.
 * 4. In Project Settings -> Script Properties, add:
 *      - DOC_ID = <DOC_ID>
 *      - WEBHOOK_SECRET = any-random-secret-string
 * 5. Click Deploy -> New deployment -> Web app:
 *      - Execute as: Me
 *      - Who has access: Anyone
 * 6. Copy the Web App URL into GitHub Secret GOOGLE_DOCS_WEBHOOK_URL,
 *    and your secret into GOOGLE_DOCS_WEBHOOK_SECRET.
 */
function doPost(e) {
  try {
    var props = PropertiesService.getScriptProperties()
    var docId = props.getProperty('DOC_ID')
    var expectedSecret = props.getProperty('WEBHOOK_SECRET') || ''
    var data = JSON.parse((e && e.postData && e.postData.contents) || '{}')

    if (expectedSecret && data.secret !== expectedSecret) {
      return ContentService
        .createTextOutput(JSON.stringify({ ok: false, error: 'Unauthorized' }))
        .setMimeType(ContentService.MimeType.JSON)
    }

    var doc = DocumentApp.openById(docId)
    var body = doc.getBody()

    body.appendHorizontalRule()
    var heading = body.appendParagraph(
      (data.dateKey || '') + ' — ' + (data.suggestedSubreddit || 'r/AI') + ' (Score ' + (data.score || 'n/a') + '/10)'
    )
    heading.setHeading(DocumentApp.ParagraphHeading.HEADING2)

    body.appendParagraph('Title: ' + (data.redditTitle || ''))
    body.appendParagraph('')
    body.appendParagraph(data.redditBody || '')
    body.appendParagraph('')
    body.appendParagraph('Source: ' + (data.sourceUrl || ''))
    body.appendParagraph('Drafted by: ' + (data.provider || '') + ' | Rated by: ' + (data.reviewer || ''))
    body.appendParagraph('Category: ' + (data.category || '') + ' | Hook: ' + (data.hookStyle || ''))
    body.appendParagraph('')

    doc.saveAndClose()

    return ContentService
      .createTextOutput(JSON.stringify({ ok: true, docUrl: doc.getUrl() }))
      .setMimeType(ContentService.MimeType.JSON)
  } catch (err) {
    return ContentService
      .createTextOutput(JSON.stringify({ ok: false, error: String(err) }))
      .setMimeType(ContentService.MimeType.JSON)
  }
}
