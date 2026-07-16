import mammoth from 'mammoth';
const r = await mammoth.convertToMarkdown({ path: 'data/portcos/PC2/inbox/office/value-creation-plan-v3.docx' });
console.log('--- first 900 chars ---');
console.log(r.value.slice(0, 900));
console.log('--- length:', r.value.length, 'messages:', JSON.stringify(r.messages.slice(0,3)));
