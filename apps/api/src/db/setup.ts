// Creates the tables and loads the dataset. Safe to run again and again.
import { readFile } from "node:fs/promises";
import { db } from "../db.ts";

const read = (path: string) => readFile(new URL(path, import.meta.url), "utf8");

const client = await db().connect();
try {
  await client.query("begin");
  await client.query(await read("./schema.sql"));

  await client.query(
    `insert into restaurants
     select * from jsonb_populate_recordset(null::restaurants, $1::jsonb)
     on conflict (id) do update set
       (name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band) =
       (excluded.name, excluded.city, excluded.cuisine, excluded.description, excluded.lat,
        excluded.lng, excluded.rating, excluded.open_hours, excluded.is_open, excluded.price_band)`,
    [await read("../../../../data/restaurants.json")],
  );

  await client.query(
    `insert into dishes
     select * from jsonb_populate_recordset(null::dishes, $1::jsonb)
     on conflict (id) do update set
       (restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating) =
       (excluded.restaurant_id, excluded.name, excluded.veg_type, excluded.jain_friendly,
        excluded.spice_level, excluded.allergens, excluded.price, excluded.prep_minutes, excluded.rating)`,
    [await read("../../../../data/dishes.json")],
  );

  await client.query("commit");
  const { rows } = await client.query(
    "select (select count(*) from restaurants)::int as restaurants, (select count(*) from dishes)::int as dishes",
  );
  console.log("Database ready:", rows[0]);
} catch (err) {
  await client.query("rollback");
  throw err;
} finally {
  client.release();
  await db().end();
}
