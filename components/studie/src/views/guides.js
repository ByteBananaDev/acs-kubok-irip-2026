// Guide pages («Как начать», «Руководство преподавателя») in the lecture layout:
// table of contents on the left, the text from content/pages/*.md on the right.
'use strict';

const { page, state, esc } = require('./layout');

function guideView({ guide, user, acsUrl, active, crumb, subtitle }) {
  if (!guide || guide.missing) {
    return page({ title: guide ? guide.title : 'Руководство', active, user, acsUrl, crumb, h1: guide ? guide.title : 'Руководство',
      body: state('planned', 'Страница готовится', 'Текст этой страницы ещё не добавлен.'), data: { page: 'guide' } });
  }
  const toc = `<nav class="lecture-toc card" aria-label="Оглавление"><div class="card-kicker">Оглавление</div><ol>` +
    guide.toc.map(t => `<li><a href="#${esc(t.id)}">${esc(t.title)}</a></li>`).join('') + '</ol></nav>';
  const body = `<div class="lecture-grid guide-grid">${toc}<article class="lecture-body card guide-body" id="guide" data-guide="${esc(guide.key)}">${guide.html}</article></div>`;
  return page({ title: guide.title, active, user, acsUrl, crumb, h1: guide.title, subtitle, body, data: { page: 'guide', guide: guide.key } });
}

module.exports = { guideView };
