# Food data

The offline catalog in `public/foods.js` contains 175 reference foods. Each entry describes one edible portion. The app can scale its nutrient amounts by the number of portions or by the ratio of the entered weight to `grams`. Energy uses kilocalories. The other quantities use grams.

## Base profiles

The U.S. Department of Agriculture, Agricultural Research Service, provides the underlying figures in [FoodData Central, SR Legacy, April 2018](https://fdc.nal.usda.gov/download-datasets/). The catalog uses the [CSV release](https://fdc.nal.usda.gov/fdc-datasets/FoodData_Central_sr_legacy_food_csv_2018-04.zip). To trace one food, look up its `fdcId` in `food.csv` and `food_nutrient.csv`. For instance, [173904 is dry regular or quick oats](https://fdc.nal.usda.gov/food-details/173904/nutrients).

| Field | USDA nutrient ID |
| --- | --- |
| Energy, `kcal` | 1008 |
| Protein, `protein` | 1003 |
| Total fat, `fat` | 1004 |
| Saturated fat, `sat` | 1258 |
| Carbohydrate by difference, `carbs` | 1005 |
| Total dietary fiber, `fiber` | 1079 |

The preparation in the food's name or portion matters. For instance, cooking changes the water content of oats. Use dry weight with dry oats and cooked weight with cooked oatmeal. Household weights use the USDA `food_portion.csv` data, fractions of those portions, or a specified standard weight. Three ounces of cooked meat or fish is approximately 85 g. Multiplying each USDA value per 100 g by the portion weight in grams and dividing by 100 gives the amount per portion. Energy is rounded to the nearest kilocalorie and gram amounts to two decimal places for scaling. The decimal places do not imply laboratory precision.

## Soluble fiber

Soluble fiber counts toward total fiber. Adding it again would double-count it. SR Legacy generally lacks a breakdown by fiber type. The `source` key on each food identifies the reference used for its soluble fiber figure. USDA remains the source of the six base values above in every case.

- `usda` covers 58 foods with zero total fiber and 23 foods without a reliable soluble fiber match. If total fiber is zero, soluble fiber is recorded as zero. If total fiber is positive and soluble fiber is unavailable, `soluble` is `null`. Daily sums with an unknown contribution represent only the known portion.
- `and` covers 10 foods using the Academy of Nutrition and Dietetics [soluble fiber table, hosted by Washington University](https://bpb-us-w2.wpmucdn.com/sites.wustl.edu/dist/e/910/files/2024/04/High-Fiber-Handouts-Combined-7d61f1c3a9acc393.pdf#page=25). For example, the estimate for half a cup of dry regular oats is 2 g.
- `kaiser` covers 14 foods using Kaiser Permanente's [Sources of Dietary Fiber and Soluble Fiber](https://insider.kaiserpermanente.org/wp-content/uploads/2020/04/Nutrition-for-Weight-Control_-Handouts_English.pdf#page=38). The table gives 1.3 g of soluble fiber for half a cup of lentils.
- `canada` covers 28 foods using Dietitians of Canada's [Food Sources of Soluble Fibre](https://barriefht.ca/wp-content/uploads/2020/03/Food_Sources_Soluble_Fibre_PEN_handout_added-2019.pdf#page=2). Half-cup servings of black, navy and lima beans use two thirds of the listed three-quarter-cup values. One cup of cooked pasta uses twice the half-cup amount. Grapefruit and peaches use the midpoint of the published ranges. Cup measures approximate the household portions in the reference, which uses metric cups.
- `mext` covers 41 foods using [Standard Tables of Food Composition in Japan, 2015, Seventh Revised Edition](https://www.mext.go.jp/en/policy/science_technology/policy/title01/detail01/sdetail01/sdetail01/1385122.htm). In the [English workbook](https://www.mext.go.jp/component/english/__icsFiles/afieldfile/2017/12/25/1374049_1r12_1.xlsx) the `Table` worksheet's item number corresponds to `mextId`. The `FIBSOL` value per 100 g is multiplied by the USDA portion weight and divided by 100.
- `chia` uses a [review published in Molecules](https://www.mdpi.com/1420-3049/25/1/11). It reports a soluble fraction of 7–15% of total fiber for chia seeds. The catalog uses the 11% midpoint for chia alone, approximately 1.07 g per ounce.

The serving tables and national databases may describe different varieties, recipes or samples. Ripeness, processing, cooking and measurement methods all affect soluble fiber. Generic entries, especially powders, breads, fortified milks and prepared foods, can differ considerably from a specific product. Use the actual package's nutrient values when available, and leave unreported soluble fiber blank.
