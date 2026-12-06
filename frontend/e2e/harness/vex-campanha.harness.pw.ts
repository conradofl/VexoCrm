// "Criar campanha com o Vex" (conversa livre) em Chromium de verdade. O que este arquivo prova:
//   - a pessoa anexa foto, vídeo e áudio de verdade (arquivos no input), escreve a ideia e envia; à IA vão só nome e
//     tipo dos arquivos, nunca o conteúdo;
//   - a proposta do Vex (teste A/B/C com pergunta e bastão) aparece em cartões com a foto, o vídeo e o áudio no passo certo;
//   - "Criar 3 rascunhos" separa um grupo por campanha na tag (/api/leads/lotes quantidade 3) e cria cada campanha como
//     RASCUNHO com o arquivo de verdade no passo; nenhuma rota de lote de envio ou disparo é chamada;
//   - cabe em 1366 e 375 px sem rolagem lateral. Prints para o Conrado.
// Uso: npx playwright test --config playwright.harness.config.ts vex-campanha
import { expect, test, type Page } from "@playwright/test";

const SHOTS = process.env.HARNESS_SHOTS_DIR || "test-results/harness";
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAKAAAABuCAIAAAAvT4++AAAaq0lEQVR42u3RY5YzgIIt0DuSz0oqpTipuGzbtm3bto07nTed1+ecKfSv6pW19gz2f/59GQEDjRol4ssYmGg8UqK+TEA0TcZI7JcpMNO0RaxfZsBGs3ZxfJkDJ827xP1lAeJo0SPeL0vgo2W/BL6sQJBWQxL/ZQ0SaD1Rkr5sQDJtpkjqly1Io+10yfiyA5m0myXZX/Ygh/ZzJe/LAeTTYYEUfjmCIjoulpIvJ1BKp2VS/uUMKui8Uqq+XEA1XdZI7ZcrqKPremn4cgONdNskzV/uoIXuW6XtywO002OHdH55gi567paeLy/QS6990v/lDQbofVCGvnzAMP33P+HgcHA4+FMHfx0BA40aJeLrGJhoPFKivk5ANE3GSOzXKTDTtEWsX2fARrN2cXydAyfNu8T9dQHiaNEj3q9L4KNlvwS+rkCQVkMS/3UNEmg9UZK+bkAybaZI6tctSKPtdMn4ugOZtJsl2V/3IIf2cyXv6wHk02GBFH49giI6LpaSrydQSqdlUv71DCrovFKqvl5ANV3WSO3XK6ij63pp+HoDjXTbJM1f76CF7lul7esDtNNjh3R+fYIueu6Wnq8v0EuvfdL/9Q0G6H1Qhr5+wDCFg8PB4eBPHvxtBAw0apSIb2NgovFIifo2AdE0GSOx36bATNMWsX6bARvN2sXxbQ6cNO8S97cFiKNFj3i/LYGPlv0S+LYCQVoNSfy3NUig9URJ+rYBybSZIqnftiCNttMl49sOZNJulmR/24Mc2s+VvG8HkE+HBVL47QiK6LhYSr6dQCmdlkn5tzOooPNKqfp2AdV0WSO1366gjq7rpeHbDTTSbZM0f7uDFrpvlbZvD9BOjx3S+e0Juui5W3q+vUAvvfZJ/7c3GKD3QRn69gHDFA4OB4eDP3nw9xEw0KhRIr6PgYnGIyXq+wRE02SMxH6fAjNNW8T6fQZsNGsXx/c5cNK8S9zfFyCOFj3i/b4EPlr2S+D7CgRpNSTx39cggdYTJen7BiTTZoqkft+CNNpOl4zvO5BJu1mS/X0Pcmg/V/K+H0A+HRZI4fcjKKLjYin5fgKldFom5d/PoILOK6Xq+wVU02WN1H6/gjq6rpeG7zfQSLdN0vz9DlrovlXavj9AOz12SOf3J+ii527p+f4CvfTaJ/3f32CA3gdl6PsHDFM4OBwcDv7kwT9GwECjRon4MQYmGo+UqB8TEE2TMRL7YwrMNG0R648ZsNGsXRw/5sBJ8y5x/1iAOFr0iPfHEvho2S+BHysQpNWQxP9YgwRaT5SkHxuQTJspkvpjC9JoO10yfuxAJu1mSfaPPcih/VzJ+3EA+XRYIIU/jqCIjoul5McJlNJpmZT/OIMKOq+Uqh8XUE2XNVL74wrq6LpeGn7cQCPdNknzjztooftWafvxAO302CGdP56gi567pefHC/TSa5/0/3iDAXoflKEfHzBM4eBwcDj4kwf/HAEDjRol4ucYmGg8UqJ+TkA0TcZI7M8pMNO0Raw/Z8BGs3Zx/JwDJ827xP1zAeJo0SPen0vgo2W/BH6uQJBWQxL/cw0SaD1Rkn5uQDJtpkjqzy1Io+10yfi5A5m0myXZP/cgh/ZzJe/nAeTTYYEU/jyCIjoulpKfJ1BKp2VS/vMMKui8Uqp+XkA1XdZI7c8rqKPremn4eQONdNskzT/voIXuW6Xt5wO002OHdP58gi567paeny/QS6990v/zDQbofVCGfn7AMIWDw8Hh4E8e/GsEDDRqlIhfY2Ci8UiJ+jUB0TQZI7G/psBM0xax/poBG83axfFrDpw07xL3rwWIo0WPeH8tgY+W/RL4tQJBWg1J/K81SKD1REn6tQHJtJkiqb+2II220yXj1w5k0m6WZP/agxzaz5W8XweQT4cFUvjrCIrouFhKfp1AKZ2WSfmvM6ig80qp+nUB1XRZI7W/rqCOruul4dcNNNJtkzT/uoMWum+Vtl8P0E6PHdL56wm66Llben69QC+99kn/rzcYoPdBGfr1AcMUDg4Hh4M/efDvETDQqFEifo+BicYjJer3BETTZIzE/p4CM01bxPp7Bmw0axfH7zlw0rxL3L8XII4WPeL9vQQ+WvZL4PcKBGk1JPG/1yCB1hMl6fcGJNNmiqT+3oI02k6XjN87kEm7WZL9ew9yaD9X8n4fQD4dFkjh7yMoouNiKfl9AqV0Wiblv8+ggs4rper3BVTTZY3U/r6COrqul4bfN9BIt03S/PsOWui+Vdp+P0A7PXZI5+8n6KLnbun5/QK99Non/b/fYIDeB2Xo9wcMUzg4HBwO/uTBf0bAQKNGifgzBiYaj5SoPxMQTZMxEvtnCsw0bRHrnxmw0axdHH/mwEnzLnH/WYA4WvSI988S+GjZL4E/KxCk1ZDE/1mDBFpPlKQ/G5BMmymS+mcL0mg7XTL+7EAm7WZJ9p89yKH9XMn7cwD5dFgghX+OoIiOi6XkzwmU0mmZlP85gwo6r5SqPxdQTZc1UvvnCuroul4a/txAI902SfOfO2ih+1Zp+/MA7fTYIZ1/nqCLnrul588L9NJrn/T/eYMBeh+UoT8fMEzh4HBwOPiTB/8dAQONGiXi7xiYaDxSov5OQDRNxkjs3ykw07RFrH9nwEazdnH8nQMnzbvE/XcB4mjRI96/S+CjZb8E/q5AkFZDEv93DRJoPVGS/m5AMm2mSOrfLUij7XTJ+LsDmbSbJdl/9yCH9nMl7+8B5NNhgRT+PYIiOi6Wkr8nUEqnZVL+9wwq6LxSqv5eQDVd1kjt3yuoo+t6afh7A4102yTNf++ghe5bpe3vA7TTY4d0/n2CLnrulp6/L9BLr33S//cNBuh9UIb+fsAwhYPDweHgTx78bwQMNGqUiH9jYKLxSIn6NwHRNBkjsf+mwEzTFrH+mwEbzdrF8W8OnDTvEve/BYijRY94/y2Bj5b9Evi3AkFaDUn8vzVIoPVESfq3Acm0mSKp/7YgjbbTJePfDmTSbpZk/9uDHNrPlbx/B5BPhwVS+O8Iiui4WEr+nUApnZZJ+b8zqKDzSqn6dwHVdFkjtf+uoI6u66Xh3w000m2TNP+7gxa6b5W2fw/QTo8d0vnvCbrouVt6/r1AL732Sf+/Nxig90EZ+vcBwxQODgeHgz95sGEEDDRqlAjDGJhoPFKiDBMQTZMxEmuYAjNNW8RqmAEbzdrFYZgDJ827xG1YgDha9IjXsAQ+WvZLwLACQVoNSbxhDRJoPVGSDBuQTJspkmrYgjTaTpcMww5k0m6WZBv2IIf2cyXPcAD5dFgghYYjKKLjYikxnEApnZZJueEMKui8UqoMF1BNlzVSa7iCOrqulwbDDTTSbZM0G+6ghe5bpc3wAO302CGdhifooudu6TG8QC+99km/4Q0G6H1QhgwfMEzh4HBwOPiTBxtHwECjRokwjoGJxiMlyjgB0TQZI7HGKTDTtEWsxhmw0axdHMY5cNK8S9zGBYijRY94jUvgo2W/BIwrEKTVkMQb1yCB1hMlybgBybSZIqnGLUij7XTJMO5AJu1mSbZxD3JoP1fyjAeQT4cFUmg8giI6LpYS4wmU0mmZlBvPoILOK6XKeAHVdFkjtcYrqKPremkw3kAj3TZJs/EOWui+VdqMD9BOjx3SaXyCLnrulh7jC/TSa5/0G99ggN4HZcj4AcMUDg4Hh4M/eXDECBho1CgREWNgovFIiYqYgGiajJHYiCkw07RFrBEzYKNZuzgi5sBJ8y5xRyxAHC16xBuxBD5a9ksgYgWCtBqS+Ig1SKD1REmK2IBk2kyR1IgtSKPtdMmI2IFM2s2S7Ig9yKH9XMmLOIB8OiyQwogjKKLjYimJOIFSOi2T8ogzqKDzSqmKuIBquqyR2ogrqKPremmIuIFGum2S5og7aKH7VmmLeIB2euyQzogn6KLnbumJeIFeeu2T/og3GKD3QRmK+IBhCgeHg8PBnzzYNAIGGjVKhGkMTDQeKVGmCYimyRiJNU2BmaYtYjXNgI1m7eIwzYGT5l3iNi1AHC16xGtaAh8t+yVgWoEgrYYk3rQGCbSeKEmmDUimzRRJNW1BGm2nS4ZpBzJpN0uyTXuQQ/u5kmc6gHw6LJBC0xEU0XGxlJhOoJROy6TcdAYVdF4pVaYLqKbLGqk1XUEdXddLg+kGGum2SZpNd9BC963SZnqAdnrskE7TE3TRc7f0mF6gl177pN/0BgP0PihDpg8YpnBwODgc/MmDI0fAQKNGiYgcAxONR0pU5ARE02SMxEZOgZmmLWKNnAEbzdrFETkHTpp3iTtyAeJo0SPeyCXw0bJfApErEKTVkMRHrkECrSdKUuQGJNNmiqRGbkEabadLRuQOZNJulmRH7kEO7edKXuQB5NNhgRRGHkERHRdLSeQJlNJpmZRHnkEFnVdKVeQFVNNljdRGXkEdXddLQ+QNNNJtkzRH3kEL3bdKW+QDtNNjh3RGPkEXPXdLT+QL9NJrn/RHvsEAvQ/KUOQHDNN///P//18g7P+wcHA4OCwcHBYODgsHh4WDw8LBYeHgcHBYODgsHBwWDg4LB4f974L/mUfAQKNGiTCPgYnGIyXKPAHRNBkjseYpMNO0RazmGbDRrF0c5jlw0rxL3OYFiKNFj3jNS+CjZb8EzCsQpNWQxJvXIIHWEyXJvAHJtJkiqeYtSKPtdMkw70Am7WZJtnkPcmg/V/LMB5BPhwVSaD6CIjoulhLzCZTSaZmUm8+ggs4rpcp8AdV0WSO15iuoo+t6aTDfQCPdNkmz+Q5a6L5V2swP0E6PHdJpfoIueu6WHvML9NJrn/Sb32CA3gdlyPwBw/TfcHA4OBz8uYMtI2CgUaNEWMbAROOREmWZgGiajJFYyxSYadoiVssM2GjWLg7LHDhp3iVuywLE0aJHvJYl8NGyXwKWFQjSakjiLWuQQOuJkmTZgGTaTJFUyxak0Xa6ZFh2IJN2syTbsgc5tJ8reZYDyKfDAim0HEERHRdLieUESum0TMotZ1BB55VSZbmAarqskVrLFdTRdb00WG6gkW6bpNlyBy103yptlgdop8cO6bQ8QRc9d0uP5QV66bVP+i1vMEDvgzJk+YBhCgeHg8PBnzzYOgIGGjVKhHUMTDQeKVHWCYimyRiJtU6BmaYtYrXOgI1m7eKwzoGT5l3iti5AHC16xGtdAh8t+yVgXYEgrYYk3roGCbSeKEnWDUimzRRJtW5BGm2nS4Z1BzJpN0uyrXuQQ/u5kmc9gHw6LJBC6xEU0XGxlFhPoJROy6TcegYVdF4pVdYLqKbLGqm1XkEdXddLg/UGGum2SZqtd9BC963SZn2AdnrskE7rE3TRc7f0WF+gl177pN/6BgP0PihD1g8YpnBwODgc/MmDbSNgoFGjRNjGwETjkRJlm4BomoyRWNsUmGnaIlbbDNho1i4O2xw4ad4lbtsCxNGiR7y2JfDRsl8CthUI0mpI4m1rkEDriZJk24Bk2kyRVNsWpNF2umTYdiCTdrMk27YHObSfK3m2A8inwwIptB1BER0XS4ntBErptEzKbWdQQeeVUmW7gGq6rJFa2xXU0XW9NNhuoJFum6TZdgctdN8qbbYHaKfHDum0PUEXPXdLj+0Feum1T/ptbzBA74MyZPuAYQoHh4PDwZ882D4CBho1SoR9DEw0HilR9gmIpskYibVPgZmmLWK1z4CNZu3isM+Bk+Zd4rYvQBwtesRrXwIfLfslYF+BIK2GJN6+Bgm0nihJ9g1Ips0USbVvQRptp0uGfQcyaTdLsu17kEP7uZJnP4B8OiyQQvsRFNFxsZTYT6CUTsuk3H4GFXReKVX2C6imyxqptV9BHV3XS4P9Bhrptkma7XfQQvet0mZ/gHZ67JBO+xN00XO39NhfoJde+6Tf/gYD9D4oQ/YPGKZwcDg4HPzJgx0jYKBRo0Q4xsBE45ES5ZiAaJqMkVjHFJhp2iJWxwzYaNYuDsccOGneJW7HAsTRoke8jiXw0bJfAo4VCNJqSOIda5BA64mS5NiAZNpMkVTHFqTRdrpkOHYgk3azJNuxBzm0nyt5jgPIp8MCKXQcQREdF0uJ4wRK6bRMyh1nUEHnlVLluIBquqyRWscV1NF1vTQ4bqCRbpuk2XEHLXTfKm2OB2inxw7pdDxBFz13S4/jBXrptU/6HW8wQO+DMuT4gGEKB4eDw8GfPNg5AgYaNUqEcwxMNB4pUc4JiKbJGIl1ToGZpi1idc6AjWbt4nDOgZPmXeJ2LkAcLXrE61wCHy37JeBcgSCthiTeuQYJtJ4oSc4NSKbNFEl1bkEabadLhnMHMmk3S7Kde5BD+7mS5zyAfDoskELnERTRcbGUOE+glE7LpNx5BhV0XilVzguopssaqXVeQR1d10uD8wYa6bZJmp130EL3rdLmfIB2euyQTucTdNFzt/Q4X6CXXvuk3/kGA/Q+KEPODximcHA4OBz8yYNdI2CgUaNEuMbAROOREuWagGiajJFY1xSYadoiVtcM2GjWLg7XHDhp3iVu1wLE0aJHvK4l8NGyXwKuFQjSakjiXWuQQOuJkuTagGTaTJFU1xak0Xa6ZLh2IJN2syTbtQc5tJ8rea4DyKfDAil0HUERHRdLiesESum0TMpdZ1BB55VS5bqAarqskVrXFdTRdb00uG6gkW6bpNl1By103yptrgdop8cO6XQ9QRc9d0uP6wV66bVP+l1vMEDvgzLk+oBhCgeHg8PBnzzYPQIGGjVKhHsMTDQeKVHuCYimyRiJdU+BmaYtYnXPgI1m7eJwz4GT5l3idi9AHC16xOteAh8t+yXgXoEgrYYk3r0GCbSeKEnuDUimzRRJdW9BGm2nS4Z7BzJpN0uy3XuQQ/u5kuc+gHw6LJBC9xEU0XGxlLhPoJROy6TcfQYVdF4pVe4LqKbLGql1X0EdXddLg/sGGum2SZrdd9BC963S5n6AdnrskE73E3TRc7f0uF+gl177pN/9BgP0PihD7g8YpnBwODgc/MmD40bAQKNGiYgbAxONR0pU3ARE02SMxMZNgZmmLWKNmwEbzdrFETcHTpp3iTtuAeJo0SPeuCXw0bJfAnErEKTVkMTHrUECrSdKUtwGJNNmiqTGbUEabadLRtwOZNJulmTH7UEO7edKXtwB5NNhgRTGHUERHRdLSdwJlNJpmZTHnUEFnVdKVdwFVNNljdTGXUEdXddLQ9wNNNJtkzTH3UEL3bdKW9wDtNNjh3TGPUEXPXdLT9wL9NJrn/THvcEAvQ/KUNwHDFM4OBwcDv7kwZ4RMNCoUSI8Y2Ci8UiJ8kxANE3GSKxnCsw0bRGrZwZsNGsXh2cOnDTvErdnAeJo0SNezxL4aNkvAc8KBGk1JPGeNUig9URJ8mxAMm2mSKpnC9JoO10yPDuQSbtZku3Zgxzaz5U8zwHk02GBFHqOoIiOi6XEcwKldFom5Z4zqKDzSqnyXEA1XdZIrecK6ui6Xho8N9BIt03S7LmDFrpvlTbPA7TTY4d0ep6gi567pcfzAr302if9njcYoPdBGfJ8wDCFg8PB4eBPHuwdAQONGiXCOwYmGo+UKO8ERNNkjMR6p8BM0xaxemfARrN2cXjnwEnzLnF7FyCOFj3i9S6Bj5b9EvCuQJBWQxLvXYMEWk+UJO8GJNNmiqR6tyCNttMlw7sDmbSbJdnePcih/VzJ8x5APh0WSKH3CIrouFhKvCdQSqdlUu49gwo6r5Qq7wVU02WN1HqvoI6u66XBewONdNskzd47aKH7VmnzPkA7PXZIp/cJuui5W3q8L9BLr33S732DAXoflCHvBwxTODgcHA7+5MG+ETDQqFEifGNgovFIifJNQDRNxkisbwrMNG0Rq28GbDRrF4dvDpw07xK3bwHiaNEjXt8S+GjZLwHfCgRpNSTxvjVIoPVESfJtQDJtpkiqbwvSaDtdMnw7kEm7WZLt24Mc2s+VPN8B5NNhgRT6jqCIjoulxHcCpXRaJuW+M6ig80qp8l1ANV3WSK3vCuroul4afDfQSLdN0uy7gxa6b5U23wO002OHdPqeoIueu6XH9wK99Non/b43GKD3QRnyfcAwhYPDweHgTx7sHwEDjRolwj8GJhqPlCj/BETTZIzE+qfATNMWsfpnwEazdnH458BJ8y5x+xcgjhY94vUvgY+W/RLwr0CQVkMS71+DBFpPlCT/BiTTZoqk+rcgjbbTJcO/A5m0myXZ/j3Iof1cyfMfQD4dFkih/wiK6LhYSvwnUEqnZVLuP4MKOq+UKv8FVNNljdT6r6COruulwX8DjXTbJM3+O2ih+1Zp8z9AOz12SKf/CbrouVt6/C/QS6990u9/gwF6H5Qh/wcMUzg4HBwO/uTBgREw0KhRIgJjYKLxSIkKTEA0TcZIbGAKzDRtEWtgBmw0axdHYA6cNO8Sd2AB4mjRI97AEvho2S+BwAoEaTUk8YE1SKD1REkKbEAybaZIamAL0mg7XTICO5BJu1mSHdiDHNrPlbzAAeTTYYEUBo6giI6LpSRwAqV0WiblgTOooPNKqQpcQDVd1kht4Arq6LpeGgI30Ei3TdIcuIMWum+VtsADtNNjh3QGnqCLnrulJ/ACvfTaJ/2BNxig90EZCnzAMIWDw8Hh4E8eHBwBA40aJSI4BiYaj5So4ARE02SMxAanwEzTFrEGZ8BGs3ZxBOfASfMucQcXII4WPeINLoGPlv0SCK5AkFZDEh9cgwRaT5Sk4AYk02aKpAa3II220yUjuAOZtJsl2cE9yKH9XMkLHkA+HRZIYfAIiui4WEqCJ1BKp2VSHjyDCjqvlKrgBVTTZY3UBq+gjq7rpSF4A4102yTNwTtooftWaQs+QDs9dkhn8Am66LlbeoIv0EuvfdIffIMBeh+UoeAHDFM4OBwcDv7kwaERMNCoUSJCY2Ci8UiJCk1ANE3GSGxoCsw0bRFraAZsNGsXR2gOnDTvEndoAeJo0SPe0BL4aNkvgdAKBGk1JPGhNUig9URJCm1AMm2mSGpoC9JoO10yQjuQSbtZkh3agxzaz5W80AHk02GBFIaOoIiOi6UkdAKldFom5aEzqKDzSqkKXUA1XdZIbegK6ui6XhpCN9BIt03SHLqDFrpvlbbQA7TTY4d0hp6gi567pSf0Ar302if9oTcYoPdBGQp9wDCFg/+vB/8PNiRc75KUlhsAAAAASUVORK5CYII=",
  "base64"
); // vitrine de mentira 160x110
const onze = (b: string) => Array.from({ length: 11 }, (_, i) => `${b} ${i + 1}`);
const CHIP_ANA = "11111111-1111-4111-8111-111111111111";
const CHIP_BRUNO = "22222222-2222-4222-8222-222222222222";

function proposta() {
  const base = { message: null, segmentation: { filters: [] }, vex: { origem: "crm", criador: "conversa" } };
  const passo = (id: string, triggerMode: string, extra: Record<string, unknown>) => ({ id, enabled: true, triggerMode, buttons: [], image: null, textVariants: [], text: "", ...extra });
  const lista = [
    {
      nome: "Novidade na vitrine", rotulo: "A", ideia: "Gancho de novidade e a foto da vitrine", avisos: [], anexosPorPasso: { foto: "a1" },
      analyticsMeta: { ...base, dispatchOptions: { waitForReply: true }, sequence: [
        passo("abre", "immediate", { order: 1, type: "text", text: "Oi! Chegou novidade aqui na loja 😊", textVariants: onze("Oi! Novidade") }),
        passo("oferta", "after_reply", { order: 2, type: "text", text: "Fitas de LED com 15% esta semana e frete grátis acima de R$ 300." }),
        passo("foto", "with_previous", { order: 3, type: "image", text: "Olha como fica na vitrine", image: { name: "vitrine.png", type: "image/png", size: 1, dataUrl: "" } }),
        passo("site", "with_previous", { order: 4, type: "link", linkUrl: "https://lojaexemplo.com.br/led", text: "Veja aqui" }),
      ] },
    },
    {
      nome: "Pergunta + vídeo", rotulo: "B", ideia: "Pergunta Sim/Não, vídeo para quem disser sim e bastão para o time", avisos: [], anexosPorPasso: { video: "a2" },
      analyticsMeta: { ...base, dispatchOptions: { waitForReply: true, handoffEnabled: true, handoffChipIds: [CHIP_ANA, CHIP_BRUNO] }, sequence: [
        passo("abre", "immediate", { order: 1, type: "text", text: "Você já usa fita de LED na loja?\n\n1. Sim\n2. Não", textVariants: onze("Usa LED?"), reply: { options: [{ id: "o1", number: 1, label: "Sim", goTo: "video", end: null }, { id: "o2", number: 2, label: "Não", goTo: null, end: "close" }], timeout: { days: 2, goTo: "lembra", end: null } } }),
        passo("video", "after_reply", { order: 2, type: "image", text: "Veja como fica instalado", then: "handoff", image: { name: "instalacao.mp4", type: "video/mp4", size: 1, dataUrl: "" } }),
        passo("lembra", "after_reply", { order: 3, type: "text", text: "Passando para lembrar da novidade de LED", then: "close" }),
      ] },
    },
    {
      nome: "Recado do dono", rotulo: "C", ideia: "Áudio do dono depois da resposta", avisos: [], anexosPorPasso: { audio: "a3" },
      analyticsMeta: { ...base, dispatchOptions: { waitForReply: true }, sequence: [
        passo("abre", "immediate", { order: 1, type: "text", text: "Posso te mandar um recado rápido?", textVariants: onze("Recado rápido?") }),
        passo("audio", "after_reply", { order: 2, type: "audio", audio: { name: "recado.ogg", type: "audio/ogg", size: 1, dataUrl: "" } }),
      ] },
    },
  ];
  // O servidor de verdade grava o rótulo do teste em analytics_meta.vex.
  return lista.map((c) => ({ ...c, analyticsMeta: { ...c.analyticsMeta, vex: { ...c.analyticsMeta.vex, rotulo: c.rotulo } } }));
}

async function servidor(page: Page) {
  const chamadas: { caminho: string; corpo: any }[] = [];
  await page.route("**/api/**", (route) => {
    const url = new URL(route.request().url());
    const corpo = route.request().postDataJSON?.() ?? null;
    chamadas.push({ caminho: url.pathname, corpo });
    if (url.pathname === "/api/campaigns/vex/conversa") {
      return route.fulfill({ json: { item: { resposta: "Montei 3 ângulos para você testar: A com a foto da vitrine, B com pergunta e o vídeo para quem disser sim (e passa para a Ana ou o Bruno), C com o seu áudio. Quer que eu mude alguma?", campanhas: proposta() } } });
    }
    if (url.pathname === "/api/leads/lotes") {
      return route.fulfill({ status: 201, json: { planilhas: [1, 2, 3].map((i) => ({ id: `lote-${i}`, nome: `Vex · Clientes antigos ${i}`, leads: corpo.tamanho })) } });
    }
    if (url.pathname === "/api/campaigns") {
      return route.fulfill({ status: 201, json: { item: { id: `camp-${corpo.analyticsMeta.vex?.rotulo || "x"}-${chamadas.length}`, name: corpo.name, status: "draft" } } });
    }
    return route.fulfill({ json: {} });
  });
  return chamadas;
}

async function conversarComArquivos(page: Page) {
  await page.locator('input[type="file"]').setInputFiles([
    { name: "vitrine.png", mimeType: "image/png", buffer: PNG },
    { name: "instalacao.mp4", mimeType: "video/mp4", buffer: Buffer.from("00000020667479706d703432", "hex") },
    { name: "recado.ogg", mimeType: "audio/ogg", buffer: Buffer.from("4f676753", "hex") },
  ]);
  await expect(page.getByRole("button", { name: /Tirar recado.ogg/ })).toBeVisible();
  await page.getByLabel("Mensagem para o Vex").fill("Campanha de fitas de LED, 15% esta semana. Quero testar 3 jeitos. Link lojaexemplo.com.br/led. Quem disser sim passa pra Ana ou Bruno.");
  await page.getByRole("button", { name: "Enviar" }).click();
  await expect(page.getByText(/Montei 3 ângulos/)).toBeVisible();
}

for (const largura of [1366, 375]) {
  test(`chat do Vex em ${largura}px: anexos, proposta A/B/C e rascunhos`, async ({ page }) => {
    await page.setViewportSize({ width: largura, height: largura > 500 ? 900 : 812 });
    const chamadas = await servidor(page);
    await page.goto("/e2e/harness/vex-campanha.html");
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${SHOTS}/vex-chat-0-inicio-${largura}.png` });
    // Exemplos para quem não sabe pedir: tocar preenche a caixa com o pedido inteiro.
    await expect(page.getByRole("button", { name: /Orçamento parado/ })).toBeVisible();
    await page.getByRole("button", { name: /Orçamento parado/ }).click();
    await expect(page.getByLabel("Mensagem para o Vex")).toHaveValue(/Para quem pediu orçamento e não fechou/);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura);
    await page.screenshot({ path: `${SHOTS}/vex-chat-0b-exemplo-${largura}.png` });

    await conversarComArquivos(page);
    const conversa = chamadas.find((c) => c.caminho === "/api/campaigns/vex/conversa")!;
    expect(conversa.corpo.anexos.map((a: any) => [a.id, a.tipo])).toEqual([["a1", "imagem"], ["a2", "video"], ["a3", "audio"]]);
    expect(JSON.stringify(conversa.corpo)).not.toContain("base64");
    await expect(page.getByText("Novidade na vitrine")).toBeVisible();
    await expect(page.getByText(/Bastão para Chip Ana e Chip Bruno/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(largura);
    await page.screenshot({ path: `${SHOTS}/vex-chat-1-proposta-${largura}.png` });
    await page.getByText(/Gostou\? Escolha quem recebe/).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${SHOTS}/vex-chat-2-criar-${largura}.png` });

    await page.getByLabel("Pessoas por campanha").fill("30");
    await page.getByRole("button", { name: /Criar 3 rascunhos/ }).click();
    await expect(page.getByText(/3 rascunhos criados/)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/vex-chat-3-criados-${largura}.png` });

    const lote = chamadas.find((c) => c.caminho === "/api/leads/lotes")!;
    expect(lote.corpo).toMatchObject({ clientId: "loja-exemplo", origem: { tipo: "tag", tag: "Clientes antigos" }, tamanho: 30, quantidade: 3 });
    const criadas = chamadas.filter((c) => c.caminho === "/api/campaigns").map((c) => c.corpo);
    expect(criadas.map((c) => c.importId)).toEqual(["lote-1", "lote-2", "lote-3"]);
    expect(criadas.every((c) => c.status === "draft")).toBe(true);
    expect(criadas[0].analyticsMeta.sequence[2].image.dataUrl).toMatch(/^data:image\/png;base64,/);
    expect(criadas[1].analyticsMeta.sequence[1].image.dataUrl).toMatch(/^data:video\/mp4;base64,/);
    expect(criadas[2].analyticsMeta.sequence[1].audio.dataUrl).toMatch(/^data:audio\/ogg;base64,/);
    expect(chamadas.some((c) => /\/dispatches|\/trigger/.test(c.caminho))).toBe(false);

    await page.getByRole("button", { name: /Abrir na Jornada/ }).first().click();
    await expect(page.getByTestId("jornada-aberta")).toHaveText(/camp-A/);
  });
}
