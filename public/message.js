import { rupees } from './money.js';

// Writes the message about one entry. With a person, it is about their share;
// without one, it lists everybody, for a group chat.
export function billMessage({ entry, groupName, nameOf, date, link, personId }) {
  const payer = nameOf(entry.paidBy), to = nameOf(entry.shares[0].memberId);
  const lines = [];
  if (personId) lines.push(`Hi ${nameOf(personId)},`);
  if (entry.kind === 'settlement') {
    lines.push(`${personId === entry.paidBy ? 'You' : payer} paid ${personId === entry.shares[0].memberId ? 'you' : to} ${rupees(entry.amount)} on ${date} (${groupName}).`);
  } else {
    lines.push(`${entry.description}: ${rupees(entry.amount)}`, `Paid by ${personId === entry.paidBy ? 'you' : payer} on ${date} (${groupName})`);
    if (personId) {
      const share = entry.shares.find((s) => s.memberId === personId)?.amount;
      if (share) lines.push(`Your share: ${rupees(share)}`);
    } else lines.push('', ...entry.shares.map((s) => `${nameOf(s.memberId)}: ${rupees(s.amount)}`));
  }
  lines.push('', `See it on Hisaab: ${link}`);
  return lines.join('\n');
}

export const whatsappLink = (phone, message) => `https://wa.me/${(phone || '').replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;
export const emailLink = (address, subject, message) =>
  `mailto:${encodeURIComponent(address).replace('%40', '@')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(message.replace(/\n/g, '\r\n'))}`;
