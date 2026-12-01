/** Cross-chat lookup is opt-in for one user turn. Only the user's own instruction is checked. */
export function requestedHistoryTopic(text: string): string | undefined {
  const input = text.trim();
  const command = /^\/(?:история|history)\s+([^\n]+)/iu.exec(input);
  if (command) return command[1].trim() || undefined;
  const request = /^(?:(?:пожалуйста|давай|можешь)[,\s]+)*(?:найди|найти|поищи|поискать|проверь|посмотри|посмотреть|покажи|вспомни|ищи)(?:,?\s+пожалуйста,?)?\s+(?:в|по|из)\s+(?:(?:наших|моих|прошлых|предыдущих|старых|других|всех)\s+)*(?:чатах|чатам|чатов|диалогах|диалогам|диалогов|истории\s+(?:чатов|переписки)|(?:нашей|прошлой|предыдущей)\s+переписке)(?=[\s,:—–-])[\s,:—–-]+([^\n]+)/iu.exec(input);
  if (!request || /(?:без\s+поиска\s+по\s+(?:чат|переписк)|не\s+(?:ищи|смотри|используй|читай)\s+(?:в\s+)?(?:прошл|истори|переписк|чат))/iu.test(input)) return;
  return request[1].trim() || undefined;
}
