/* Ponte entre as ferramentas e o site da Mesa.
   Avisa a página principal sempre que a ferramenta salva algo, sem depender
   do evento "storage" (que alguns navegadores, como o Safari, nem sempre
   entregam entre a página e os seus iframes). */
(function () {
  try {
    var P = window.parent;
    if (P === window || !P.FH || !P.FH.local) return;
    var set = Storage.prototype.setItem, rm = Storage.prototype.removeItem;
    Storage.prototype.setItem = function (k, v) {
      set.call(this, k, v);
      if (this === window.localStorage) { try { P.FH.local(String(k), String(v)); } catch (e) { } }
    };
    Storage.prototype.removeItem = function (k) {
      rm.call(this, k);
      if (this === window.localStorage) { try { P.FH.local(String(k), null); } catch (e) { } }
    };
  } catch (e) { }
})();
