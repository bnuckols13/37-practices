// The book-news sign-up box: sends the form without leaving the page.
// The address itself never goes to analytics.
(function () {
  'use strict';
  var form = document.getElementById('newsForm');
  if (!form || !window.fetch || !window.FormData) return;
  var msg = form.querySelector('.signup-msg');
  var row = form.querySelector('.signup-row');
  var btn = form.querySelector('button');
  var label = btn.textContent;
  var MAIL = 'brianjnuckols@gmail.com';

  function track(event, params) { if (window.track) window.track(event, params); }
  function say(text) { msg.textContent = text; msg.hidden = false; }

  form.addEventListener('focusin', function started() {
    form.removeEventListener('focusin', started);
    track('form_start', { form_id: 'newsForm' });
  });

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    btn.disabled = true;
    btn.textContent = 'Sending…';
    msg.hidden = true;
    var slow = setTimeout(function () {
      say('Still sending: the mail service is slow to answer just now, so please keep this page open.');
    }, 10000);
    function fail(text) {
      clearTimeout(slow);
      btn.disabled = false;
      btn.textContent = label;
      say(text);
    }
    fetch(form.action, { method: 'POST', body: new FormData(form), headers: { Accept: 'application/json' } })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (d) {
          var refused = !!d && (d.success === false || d.success === 'false');
          if (r.ok && !refused) {
            clearTimeout(slow);
            form.reset();
            row.hidden = true;
            say('Thank you. You are on the list.');
            track('generate_lead', { form_id: 'newsForm', lead_type: 'book_news' });
          } else if (d && d.errors && d.errors.length) {
            fail(d.errors.map(function (x) { return x.message; }).join(', '));
          } else {
            fail('That did not go through. Please email ' + MAIL + ' and ask to be added.');
          }
        });
      })
      .catch(function () {
        fail('Couldn’t reach the server. Please email ' + MAIL + ' and ask to be added.');
      });
  });
})();
